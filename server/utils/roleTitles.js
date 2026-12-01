// utils/roleTitles.js
// The job title printed on a certificate comes from the user's role. Nothing extra is stored on the user.
const ROLE_TITLES = {
  ceo: 'Chief Executive Officer',
  qa: 'Quality Assurance Manager',
  qc: 'Quality Control Manager',
  operator: 'QC Intern', // change this to whatever operators should be called on certificates
};

const titleFor = (role) => ROLE_TITLES[role] || (role ? String(role).toUpperCase() : '');

// The name field on your User model may be called something else; this tries the common ones.
const displayName = (u) => (u && (u.name || u.fullName || u.username || u.email)) || 'Unknown';

// Small snapshot saved on the batch, so a certificate never changes if the user is renamed or deleted later
const actor = (u) => ({ userId: u._id || u.id, name: displayName(u), title: titleFor(u.role) });

module.exports = { ROLE_TITLES, titleFor, displayName, actor };