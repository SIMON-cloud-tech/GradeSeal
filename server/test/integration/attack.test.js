// server/test/integration/attack.test.js
// Deliberately tries to break GradeSeal the way an attacker would. A FAILING test here = a hole to fix.
// Run: npx jest test/integration/attack.test.js
const crypto = require('node:crypto');
const { privateKey } = crypto.generateKeyPairSync('ed25519');
process.env.ED25519_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });

jest.mock('pdfkit', () => {
  const { EventEmitter } = require('node:events');
  return jest.fn().mockImplementation(() => {
    const doc = new EventEmitter();
    let dest = null;
    const chain = () => doc;
    Object.assign(doc, {
      x: 50, y: 50, pipe(d) { dest = d; return d; },
      addPage: chain, save: chain, restore: chain, lineWidth: chain, strokeColor: chain, dash: chain,
      undash: chain, rect: chain, stroke: chain, image: chain, fillColor: chain, font: chain,
      fontSize: chain, text: chain, moveDown: chain,
      end() {
        const buf = Buffer.from('%PDF-1.4 mock');
        doc.emit('data', buf); doc.emit('end');
        if (dest) { if (dest.write) dest.write(buf); if (dest.end) dest.end(); }
        return doc;
      },
    });
    return doc;
  });
});
jest.mock('../../utils/uploadToCloudinary', () => ({
  uploadToCloudinary: jest.fn(async () => 'https://res.cloudinary.com/test/image/upload/x.jpg'),
  uploadPdfToCloudinary: jest.fn(async (_b, coaId) => `https://res.cloudinary.com/test/raw/upload/${coaId}.pdf`),
}));
jest.mock('../../utils/sendEmail', () => ({ sendOTPEmail: jest.fn(async () => {}) })); // never send real emails

const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const app = require('../../server');
const User = require('../../models/User');

const LOGIN = '/api/login';
const PROFILE = '/api/profile';
const SEND_OTP = '/api/reset/send-otp';
const PASSWORD = 'correct-horse-9';
const FAKE_ID = '64b7f0000000000000000001';
const GOOD = { gelThickness: '+++', impurity: '0.8', rotation: '-28', colour: 'Pale amber', moisture: '12.2', diameter: '15', ringTest: 'Pass' };
const BAD = { ...GOOD, moisture: '19.0' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const rand = () => Math.random().toString(36).slice(2, 8);

const setup = async () => {
  const users = {};
  const cookies = {};
  for (const role of ['ceo', 'operator', 'buyer']) {
    users[role] = await User.create({
      name: role, email: `${role}-${Date.now()}-${rand()}@test.com`,
      password: await bcrypt.hash(PASSWORD, 4), role, status: 'active',
    });
    const res = await request(app).post(LOGIN).send({ email: users[role].email, password: PASSWORD });
    cookies[role] = res.headers['set-cookie'];
  }
  const limits = { gelThickness: '+++', impurity: { min: '', max: '1.5' }, moisture: { min: '', max: '14.0' }, ringTest: 'Pass' };
  const gov = await request(app).post('/api/specifications').set('Cookie', cookies.ceo)
    .send({ type: 'government', authority: 'KEBS', region: 'Kenya', product: 'Gum Arabic', limits });
  const cli = await request(app).post('/api/specifications').set('Cookie', cookies.ceo)
    .send({ type: 'client', client: 'Acme', product: 'Gum Arabic', limits: { ...limits, moisture: { min: '', max: '13.0' } } });
  return { users, cookies, standardId: gov.body._id, clientSpecId: cli.body._id };
};

const newBatch = (ctx, extra = {}) => ({
  productName: 'Gum Arabic', palletNumber: 'PLT-ATK', startingBagId: 'ATTK-0001', batchNo: `B-ATK-${Date.now()}-${rand()}`,
  lotNo: 'L1', origin: 'Isiolo', numberOfBags: 5, clientSpecId: ctx.clientSpecId, standardId: ctx.standardId, ...extra,
});
const sample = (cookie, id, measurements, fields = {}) => {
  let r = request(app).post(`/api/batches/${id}/sample`).set('Cookie', cookie).field('measurements', JSON.stringify(measurements));
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r;
};

describe('1. Anonymous callers', () => {
  it('every protected route refuses a request with no login', async () => {
    const routes = [
      ['get', '/api/profile'], ['get', '/api/batches'], ['post', '/api/batches'],
      ['get', '/api/specifications'], ['post', '/api/specifications'],
      ['get', '/api/coas'], [`get`, `/api/coas/${FAKE_ID}`], ['get', '/api/scanlogs'],
      ['post', `/api/batches/${FAKE_ID}/assign-sample`], ['post', `/api/batches/${FAKE_ID}/sample`],
      ['post', `/api/batches/${FAKE_ID}/approve`], ['get', `/api/batches/${FAKE_ID}/manifest`],
      ['get', `/api/batches/${FAKE_ID}/labels`], ['get', `/api/batches/${FAKE_ID}/qr-labels`],
      ['patch', `/api/batches/${FAKE_ID}/printed`], ['put', `/api/batches/${FAKE_ID}/status`],
      ['get', '/api/users'], ['post', '/api/users'],
    ];
    const open = [];
    for (const [method, path] of routes) {
      const res = await request(app)[method](path).send({});
      if (![401, 404].includes(res.status)) open.push(`${method.toUpperCase()} ${path} -> ${res.status}`); // 404 = path not in your app
    }
    expect(open).toEqual([]);
  });
});

describe('2. Forged and abused tokens', () => {
  it('forged, tampered, expired and malformed tokens are all refused', async () => {
    const ctx = await setup();
    const id = ctx.users.ceo._id.toString();
    const real = jwt.sign({ id, email: ctx.users.ceo.email }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const [h, , s] = real.split('.');

    const tokens = {
      'wrong secret': jwt.sign({ id }, 'not-the-secret'),
      'alg none': `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ id })}.`,
      expired: jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: -60 }),
      'payload swapped, old signature': `${h}.${b64({ id: ctx.users.operator._id.toString() })}.${s}`,
      garbage: 'abc.def.ghi',
    };
    const failures = [];
    for (const [name, t] of Object.entries(tokens)) {
      const viaHeader = await request(app).get(PROFILE).set('Authorization', `Bearer ${t}`);
      const viaCookie = await request(app).get(PROFILE).set('Cookie', `token=${t}`);
      if (viaHeader.status !== 401) failures.push(`${name} via header -> ${viaHeader.status}`);
      if (viaCookie.status !== 401) failures.push(`${name} via cookie -> ${viaCookie.status}`);
    }
    for (const header of ['Bearer', 'Bearer ', 'Bearer null', 'Bearer undefined', 'Basic dXNlcjpwYXNz']) {
      const res = await request(app).get(PROFILE).set('Authorization', header);
      if (res.status !== 401) failures.push(`header "${header}" -> ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('a valid token for a deleted user stops working', async () => {
    const ctx = await setup();
    await User.deleteOne({ _id: ctx.users.operator._id });
    const res = await request(app).get(PROFILE).set('Cookie', ctx.cookies.operator);
    expect(res.status).toBe(401);
  });

  it('a role written inside the token is ignored (the role comes from the database)', async () => {
    const ctx = await setup();
    const liar = jwt.sign({ id: ctx.users.operator._id.toString(), email: 'x@test.com', role: 'ceo' }, process.env.JWT_SECRET);
    const res = await request(app).post(`/api/batches/${FAKE_ID}/approve`).set('Authorization', `Bearer ${liar}`);
    expect(res.status).toBe(403);
  });
});

describe('3. Privilege escalation', () => {
  it('buyers and operators cannot reach actions above their role', async () => {
    const ctx = await setup();
    const buyerBlocked = [
      ['post', '/api/batches'], ['post', `/api/batches/${FAKE_ID}/assign-sample`], ['post', `/api/batches/${FAKE_ID}/sample`],
      ['post', `/api/batches/${FAKE_ID}/approve`], ['get', `/api/batches/${FAKE_ID}/manifest`], ['get', `/api/batches/${FAKE_ID}/labels`],
      ['get', `/api/batches/${FAKE_ID}/qr-labels`], ['patch', `/api/batches/${FAKE_ID}/printed`],
      ['put', `/api/batches/${FAKE_ID}/status`], ['post', '/api/specifications'],
    ];
    // Assumed policy: CEO approves, prints, recalls and manages specs. Change this list if your policy differs.
    const operatorBlocked = [
      ['post', `/api/batches/${FAKE_ID}/approve`], ['patch', `/api/batches/${FAKE_ID}/printed`],
      ['put', `/api/batches/${FAKE_ID}/status`], ['post', '/api/specifications'],
    ];
    const leaks = [];
    for (const [role, list] of [['buyer', buyerBlocked], ['operator', operatorBlocked]]) {
      for (const [method, path] of list) {
        const res = await request(app)[method](path).set('Cookie', ctx.cookies[role]).send({});
        if (res.status !== 403) leaks.push(`${role} ${method.toUpperCase()} ${path} -> ${res.status}`);
      }
    }
    expect(leaks).toEqual([]);
  });
});

describe('4. The client must not control what the server decides', () => {
  it('cannot set status/verdict/COA at creation, force a verdict, or choose the sampled bag', async () => {
    const ctx = await setup();
    const create = await request(app).post('/api/batches').set('Cookie', ctx.cookies.operator).send(newBatch(ctx, {
      qcStatus: 'Approved', verdict: 'Pass', sampledBagId: 'ATTK-0001',
      coaDetails: { coaId: 'COA-FAKE', status: 'Approved', pdfUrl: 'https://evil.example/x.pdf' },
    }));
    expect(create.status).toBe(201);
    expect(create.body.qcStatus).toBe('Awaiting Sample');
    expect(create.body.verdict).not.toBe('Pass');
    expect(create.body.coaDetails?.coaId).toBeUndefined();
    expect(create.body.sampledBagId || '').toBe('');

    const id = create.body._id;
    const assign = await request(app).post(`/api/batches/${id}/assign-sample`).set('Cookie', ctx.cookies.operator);
    const drawn = assign.body.sampledBagId;

    // Failing results with "verdict=Pass" typed in must still be rejected
    const forged = await sample(ctx.cookies.operator, id, BAD, { verdict: 'Pass', qcStatus: 'Pending Approval' });
    expect(forged.status).toBeGreaterThanOrEqual(400);

    // Passing results with a chosen bag must keep the bag the SERVER drew
    const other = drawn === 'ATTK-0001' ? 'ATTK-0002' : 'ATTK-0001';
    const ok = await sample(ctx.cookies.operator, id, GOOD, { sampledBagId: other, bagId: other });
    expect(ok.status).toBe(200);
    expect(ok.body.sampledBagId).toBe(drawn);
  }, 240000);
});

describe('5. Public verify page', () => {
  it('never leaks details for bad scans and survives hostile input', async () => {
    const ctx = await setup();
    const b = await request(app).post('/api/batches').set('Cookie', ctx.cookies.operator).send(newBatch(ctx));
    const id = b.body._id;
    const drawn = (await request(app).post(`/api/batches/${id}/assign-sample`).set('Cookie', ctx.cookies.operator)).body.sampledBagId;
    expect((await sample(ctx.cookies.operator, id, GOOD)).status).toBe(200);
    const ap = await request(app).post(`/api/batches/${id}/approve`).set('Cookie', ctx.cookies.ceo);
    expect(ap.status).toBe(200);
    const coaId = ap.body.coaDetails.coaId;
    const goodBag = ['ATTK-0001', 'ATTK-0002'].find((x) => x !== drawn);

    const secrets = ['product', 'origin', 'batchNo', 'lotNo', 'measurements', 'pdfUrl', 'verdict', 'signatureValid'];
    const leaky = (body) => secrets.filter((k) => body[k] !== undefined);

    const valid = await request(app).get(`/api/verify/${coaId}/${goodBag}`);
    expect(valid.body.result).toBe('Valid');

    const attempts = {
      'sampled bag': `/api/verify/${coaId}/${drawn}`,
      'bag from nowhere': `/api/verify/${coaId}/ATTK-9999`,
      'unknown COA': `/api/verify/COA-DOES-NOT-EXIST/${goodBag}`,
    };
    const leaks = [];
    for (const [name, path] of Object.entries(attempts)) {
      const res = await request(app).get(path);
      if (res.body.result === 'Valid') leaks.push(`${name} came back Valid`);
      if (leaky(res.body).length) leaks.push(`${name} leaked: ${leaky(res.body).join(', ')}`);
    }

    const hostile = ["'; DROP TABLE users;--", '../../etc/passwd', '%00', '{"$ne":null}', '<script>alert(1)</script>', 'a'.repeat(5000)];
    for (const h of hostile) {
      const res = await request(app).get(`/api/verify/${encodeURIComponent(h)}/${encodeURIComponent(h)}`);
      if (res.status >= 500) leaks.push(`hostile id crashed the server (${res.status})`);
      if (res.body.result === 'Valid') leaks.push('hostile id came back Valid');
      if (!/json/.test(res.headers['content-type'] || '')) leaks.push('non-JSON reply to a hostile id');
    }
    expect(leaks).toEqual([]);
  }, 240000);
});

describe('6. Odd input and abuse', () => {
  it('search parameters cannot inject or hang the server', async () => {
    const ctx = await setup();
    const t0 = Date.now();
    const redos = await request(app).get('/api/batches').query({ search: `(a+)+$${'a'.repeat(40)}!` }).set('Cookie', ctx.cookies.ceo);
    expect(redos.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(30000);
    const op = await request(app).get('/api/batches?status[$ne]=Approved').set('Cookie', ctx.cookies.ceo);
    expect([200, 400]).toContain(op.status);
  });

  it('malformed or oversized bodies get a clean error, no stack trace', async () => {
    const bad = await request(app).post(LOGIN).set('Content-Type', 'application/json').send('{"email": ');
    expect(bad.status).toBe(400);
    expect(bad.text).not.toMatch(/node_modules|SyntaxError|at .*\.js/);

    const huge = await request(app).post(LOGIN).send({ email: 'a@b.com', password: 'x'.repeat(2 * 1024 * 1024) });
    expect(huge.status).toBe(413);
  });

  it('a website on another origin is not granted access (CORS)', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).not.toBe('https://evil.example');
    expect(res.headers['access-control-allow-origin']).not.toBe('*');
    const pre = await request(app).options(PROFILE).set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'GET');
    expect(pre.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });

  it('does not advertise Express or skip basic security headers (add helmet)', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

// These switch NODE_ENV off 'test' for a moment so the rate limiters are really active. Keep them LAST.
describe('7. Brute force', () => {
  const withLimits = async (fn) => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try { await fn(); } finally { process.env.NODE_ENV = prev; }
  };

  it('login is blocked after 10 wrong attempts', async () => {
    await withLimits(async () => {
      const statuses = [];
      for (let i = 0; i < 11; i++) {
        statuses.push((await request(app).post(LOGIN).send({ email: 'victim@test.com', password: `guess-${i}-xxxx` })).status);
      }
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses[10]).toBe(429);
    });
  });

  it('reset-code requests are blocked after 5 per IP', async () => {
    await withLimits(async () => {
      const statuses = [];
      for (let i = 0; i < 6; i++) {
        statuses.push((await request(app).post(SEND_OTP).send({ email: `nobody${i}@test.com` })).status);
      }
      expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
      expect(statuses[5]).toBe(429);
    });
  });
});