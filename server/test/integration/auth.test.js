// server/test/integration/auth.test.js
jest.mock('../../utils/sendEmail', () => ({ sendOTPEmail: jest.fn(async () => {}) }));

const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../../server');
const User = require('../../models/User');
const OtpStore = require('../../models/otpStore');
const { sendOTPEmail } = require('../../utils/sendEmail');

// Adjust if your server.js mounts these routers somewhere else
const REGISTER = '/api/register';
const LOGIN = '/api/login';
const PROFILE = '/api/profile';
const LOGOUT = '/api/logout';
const SEND = '/api/reset/send-otp';
const VERIFY = '/api/reset/verify-otp';
const RESET = '/api/reset/reset-password';

const PASSWORD = 'correct-horse-9';
const makeUser = async (over = {}) =>
  User.create({
    name: 'Test User',
    email: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`,
    password: await bcrypt.hash(PASSWORD, 4),
    role: 'ceo',
    status: 'active',
    ...over,
  });
const login = (email, password = PASSWORD) => request(app).post(LOGIN).send({ email, password });
const lastOtp = () => sendOTPEmail.mock.calls.at(-1)[1];

beforeEach(() => sendOTPEmail.mockClear());

describe('Login', () => {
  it('logs in, sets an httpOnly cookie and never returns the password', async () => {
    const u = await makeUser();
    const res = await login(u.email);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(u.email);
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
    const cookie = res.headers['set-cookie'].join(';');
    expect(cookie).toMatch(/token=/);
    expect(cookie).toMatch(/HttpOnly/i);
  });

  it('wrong password and unknown email give the same 401 answer', async () => {
    const u = await makeUser();
    const wrong = await login(u.email, 'not-the-password');
    const unknown = await login('nobody@test.com');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('a suspended user gets 403 only with the right password (wrong password stays 401)', async () => {
    const u = await makeUser({ status: 'suspended' });
    expect((await login(u.email)).status).toBe(403);
    expect((await login(u.email, 'not-the-password')).status).toBe(401);
  });

  it('rejects NoSQL operator objects with 400 and no cookie', async () => {
    await makeUser();
    const res = await request(app).post(LOGIN).send({ email: { $ne: null }, password: { $ne: null } });
    expect(res.status).toBe(400);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('rejects a non-string password with 400', async () => {
    const u = await makeUser();
    const res = await request(app).post(LOGIN).send({ email: u.email, password: { $gt: '' } });
    expect(res.status).toBe(400);
  });
});

describe('Session', () => {
  it('profile needs a cookie, and never returns the password', async () => {
    expect((await request(app).get(PROFILE)).status).toBe(401);
    const u = await makeUser();
    const cookie = (await login(u.email)).headers['set-cookie'];
    const res = await request(app).get(PROFILE).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(u.email);
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
  });

  it('logout clears the cookie', async () => {
    const res = await request(app).post(LOGOUT);
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'].join(';')).toMatch(/token=;/);
  });

  it('a token stops working on protected routes once the user is suspended', async () => {
    const u = await makeUser({ role: 'ceo' });
    const cookie = (await login(u.email)).headers['set-cookie'];
    await User.updateOne({ _id: u._id }, { status: 'suspended' });

    const profile = await request(app).get(PROFILE).set('Cookie', cookie);
    expect([401, 403]).toContain(profile.status);

    // An empty body would give 400 (validation) if auth let the request through
    const protectedRoute = await request(app).post('/api/batches').set('Cookie', cookie).send({});
    expect([401, 403]).toContain(protectedRoute.status);
  });
});

describe('Register (bootstrap)', () => {
  it('creates the first account as ceo, then refuses any more', async () => {
    const first = await request(app).post(REGISTER).send({ fullName: 'First Admin', email: 'admin@test.com', password: PASSWORD });
    expect(first.status).toBe(201);
    expect(first.body.user.role).toBe('ceo');

    const second = await request(app).post(REGISTER).send({ fullName: 'Intruder', email: 'intruder@test.com', password: PASSWORD });
    expect(second.status).toBe(403);
    expect(await User.countDocuments()).toBe(1);
  });

  it('rejects a short password and non-string fields', async () => {
    const short = await request(app).post(REGISTER).send({ fullName: 'A', email: 'a@test.com', password: 'short' });
    expect(short.status).toBe(400);
    const obj = await request(app).post(REGISTER).send({ fullName: { x: 1 }, email: 'a@test.com', password: PASSWORD });
    expect(obj.status).toBe(400);
  });
});

describe('Password reset', () => {
  it('answers the same for unknown emails and sends nothing', async () => {
    const res = await request(app).post(SEND).send({ email: 'nobody@test.com' });
    expect(res.status).toBe(200);
    expect(sendOTPEmail).not.toHaveBeenCalled();
    expect(res.body.otp).toBeUndefined();
  });

  it('full flow: send, verify, reset, then the new password works and the code cannot be reused', async () => {
    const u = await makeUser();
    expect((await request(app).post(SEND).send({ email: u.email })).status).toBe(200);
    const otp = lastOtp();
    expect(otp).toMatch(/^\d{6}$/);

    expect((await request(app).post(VERIFY).send({ email: u.email, otp })).status).toBe(200);
    const reset = await request(app).post(RESET).send({ email: u.email, otp, newPassword: 'brand-new-pass-1' });
    expect(reset.status).toBe(200);

    expect((await login(u.email, 'brand-new-pass-1')).status).toBe(200);
    expect((await login(u.email, PASSWORD)).status).toBe(401);
    const reuse = await request(app).post(RESET).send({ email: u.email, otp, newPassword: 'another-pass-22' });
    expect(reuse.status).toBe(400);
  });

  it('a wrong code is rejected and a short new password is refused', async () => {
    const u = await makeUser();
    await request(app).post(SEND).send({ email: u.email });
    const otp = lastOtp();
    const wrong = otp === '111111' ? '222222' : '111111';
    expect((await request(app).post(VERIFY).send({ email: u.email, otp: wrong })).status).toBe(400);
    const short = await request(app).post(RESET).send({ email: u.email, otp, newPassword: 'short' });
    expect(short.status).toBe(400);
  });

  it('20 parallel wrong guesses use only 5 attempts and burn the code', async () => {
    const u = await makeUser();
    await request(app).post(SEND).send({ email: u.email });
    const otp = lastOtp();
    const wrong = otp === '111111' ? '222222' : '111111';

    const burst = await Promise.all(
      Array.from({ length: 20 }, () => request(app).post(VERIFY).send({ email: u.email, otp: wrong }))
    );
    burst.forEach((r) => expect(r.status).toBe(400));

    const rec = await OtpStore.findOne({ email: u.email });
    expect(rec.attempts).toBe(5); // never more, even under parallel requests

    // the real code no longer works either
    const right = await request(app).post(VERIFY).send({ email: u.email, otp });
    expect(right.status).toBe(400);
  });

  it('only one code per minute is issued for the same account', async () => {
    const u = await makeUser();
    await request(app).post(SEND).send({ email: u.email });
    await request(app).post(SEND).send({ email: u.email });
    expect(sendOTPEmail).toHaveBeenCalledTimes(1);
  });

  it('non-string inputs are rejected with 400', async () => {
    const res = await request(app).post(VERIFY).send({ email: { $ne: null }, otp: { $ne: null } });
    expect(res.status).toBe(400);
  });
});