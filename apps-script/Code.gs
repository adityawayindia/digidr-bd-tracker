/**
 * DigiDr BD Tracker — Google Sheets backend (Apps Script web app).
 *
 * The Sheet is the single source of truth. Tabs (created by setup()):
 *   Doctors   one row per doctor, updated in place
 *   Calls     one row per logged call
 *   Plan      notes for a given day's plan
 *   Pitch     key/value content for the "About DigiDr" screen
 *   Onboarding one row per submitted doctor onboarding form (photos go to Drive)
 *   Objections / Wins / Insights  learnings a BD records with a call
 *   Activity  append-only audit log of every change (shown in "Sheet Log")
 *   Users     who may sign in: email, name, phone, active (Y/N), password (plain text,
 *             visible to the sheet admin). Change the password cell to reset it.
 *   Sessions  sign-in tokens (managed by the script, don't edit)
 *
 * See README.md in this folder for deployment steps.
 */

// Optional shared key. If set, the app must be configured with the same key.
const TEAM_KEY = '';
const TZ = 'Asia/Kolkata';

const SCHEMA = {
  Doctors:  ['id', 'name', 'email', 'mobile', 'dept', 'status', 'followup', 'remarks',
             'addedBy', 'addedByEmail', 'addedOn', 'updatedBy', 'updatedAt',
             'interestedOn', 'formOn', 'onboardedOn'],
  Calls:    ['id', 'date', 'time', 'docId', 'docName', 'dept', 'outcome', 'notes', 'next',
             'by', 'byEmail', 'byPhone', 'meaningful'],
  Plan:     ['id', 'forDate', 'text', 'by', 'createdAt'],
  Pitch:    ['key', 'value', 'updatedBy', 'updatedAt'],
  Activity: ['timestamp', 'by', 'action', 'details'],
  Onboarding: ['id', 'submittedAt', 'by', 'byEmail', 'doctorId', 'name', 'email', 'phone',
             'specialty', 'subSpecialty', 'gender', 'registrationCouncil', 'stateCouncil',
             'regdNo', 'registrationYear', 'yearsExperience', 'qualifications', 'fellowships',
             'medicalInstitute', 'clinics', 'about', 'termsAccepted', 'photoUrl',
             'pincode', 'district', 'state'],
  Objections: ['id', 'date', 'by', 'byEmail', 'callId', 'docId', 'docName',
             'objection', 'reason', 'howAddressed', 'resolved', 'supportNeeded'],
  Wins:     ['id', 'date', 'by', 'byEmail', 'callId', 'docId', 'docName',
             'approach', 'interest', 'usp', 'helped', 'tip'],
  Insights: ['id', 'date', 'by', 'byEmail', 'callId', 'docId', 'docName', 'type', 'note'],
  Users:    ['email', 'name', 'phone', 'active', 'password'],
  Sessions: ['token', 'email', 'expires']
};
const MIN_PASSWORD = 6;
const SESSION_DAYS = 7;
const MAX_FAILS = 5;          // wrong passwords before the email is locked...
const LOCK_SECONDS = 15 * 60; // ...for this long

const PHOTO_FOLDER = 'DigiDr onboarding photos';
const MAX_CELL = 45000; // Sheets allows 50,000 characters in a cell

// Doctor statuses. Only DigiDr marks a doctor Onboarded, by editing the Doctors tab;
// onEdit() then records the date. A BD can never set it from the app.
const STATUSES = ['New', 'Contacted', 'Interested', 'Form submitted', 'Onboarded', 'Not Interested'];
const LEARNING_FIELDS = {
  Objections: ['objection', 'reason', 'howAddressed', 'resolved', 'supportNeeded'],
  Wins: ['approach', 'interest', 'usp', 'helped', 'tip'],
  Insights: ['type', 'note']
};

const PITCH_KEYS = ['what', 'why', 'steps', 'time', 'script'];
const AUDIT_FIELDS = ['updatedBy', 'updatedAt'];

// ---------- one-time setup (run from the Apps Script editor) ----------
function setup() {
  Object.keys(SCHEMA).forEach(getSheet_);
  photoFolder_(); // asks for the Drive permission now, not on the first upload
  const n = importFormResponses_();
  Logger.log('Setup done. Imported ' + n + ' row(s) from Google Form responses.');
}

// Updating an existing setup: run this once after pasting a new version. It adds any
// new tabs and columns, approves Drive access and adds the status dropdown.
// Unlike setup, it does not import Google Form responses again.
function setupOnboarding() {
  Object.keys(SCHEMA).forEach(getSheet_);
  photoFolder_();
  const sh = getSheet_('Doctors');
  const col = SCHEMA.Doctors.indexOf('status') + 1;
  sh.getRange(2, col, sh.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build());
}

// Runs by itself when someone edits the Sheet by hand (not when the app writes).
// When DigiDr sets a doctor's status, record the stage dates the weekly report counts.
function onEdit(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet();
  if (sh.getName() !== 'Doctors') return;
  const h = SCHEMA.Doctors;
  const col = h.indexOf('status') + 1;
  const r = e.range;
  if (col < r.getColumn() || col > r.getLastColumn()) return;
  const first = Math.max(2, r.getRow());
  const last = r.getLastRow();
  if (last < first) return;
  const rows = sh.getRange(first, 1, last - first + 1, h.length).getValues();
  rows.forEach((v, i) => {
    const cur = {};
    h.forEach((k, j) => { cur[k] = cell_(v[j]); });
    const set = stageDates_(cur.status, cur);
    if (cur.status === 'Onboarded' && !cur.onboardedOn) set.onboardedOn = today_();
    if (!Object.keys(set).length) return;
    set.updatedBy = 'DigiDr (Sheet)';
    set.updatedAt = nowStr_();
    Object.keys(set).forEach(k => {
      sh.getRange(first + i, h.indexOf(k) + 1).setNumberFormat('@').setValue(set[k]);
    });
    if (set.onboardedOn && cur.addedBy) {
      log_(cur.addedBy, 'Onboarding confirmed', cur.name + ' was marked Onboarded by DigiDr');
    }
  });
}

// ---------- web app entry points ----------
function doGet() {
  return json_({ ok: true, result: 'DigiDr BD Tracker API is running' });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  if (TEAM_KEY && req.key !== TEAM_KEY) return json_({ ok: false, error: 'Invalid team key' });

  // Every action except login needs a valid session. The user is taken from the
  // session, never from what the browser says.
  let user = null;
  if (req.action !== 'login') {
    user = sessionUser_(req.token);
    if (!user) return json_({ ok: false, auth: true, error: 'Please sign in again' });
  }

  const isRead = req.action === 'getAll';
  const lock = LockService.getScriptLock();
  let locked = false;
  if (!isRead) {
    // Writes run one at a time so simultaneous edits can't interleave. If the sheet
    // is busy for too long the app is told to retry, not to discard the change.
    try {
      lock.waitLock(25000);
      locked = true;
    } catch (err) {
      return json_({ ok: false, retry: true, error: 'Sheet is busy, will retry' });
    }
  }
  try {
    if (req.action === 'login') return json_(login_(req.data || {}));
    if (req.action === 'logout') return json_({ ok: true, result: logout_(req.token) });
    return json_({ ok: true, result: handle_(req.action, req.data || {}, user) });
  } catch (err) {
    // Only our own refusals are final. Anything else (Google service errors, timeouts)
    // is marked retry so the app keeps the change instead of discarding it.
    return json_({ ok: false, retry: !(err && err.rejected), error: String(err && err.message || err) });
  } finally {
    if (locked) lock.releaseLock();
  }
}

function handle_(action, data, user) {
  const by = user.name;
  switch (action) {
    case 'getAll':       return getAll_(user);
    case 'saveDoctor':   return saveDoctor_(data, user);
    case 'deleteDoctor': return deleteDoctor_(data, user);
    case 'logCall':      return logCall_(data, user);
    case 'addPlan':      return addPlan_(data, user);
    case 'deletePlan':   return deletePlan_(data, user);
    case 'onboardDoctor': return onboardDoctor_(data, user);
    case 'savePitch':    return savePitch_(data, by);
    default: throw rejected_('Unknown action: ' + action);
  }
}

// A change the sheet refuses on purpose; sending it again would not help.
function rejected_(message) {
  const err = new Error(message);
  err.rejected = true;
  return err;
}

// ---------- authentication ----------
function login_(d) {
  const email = String(d.email || '').trim().toLowerCase();
  const password = String(d.password || '');
  const fail = { ok: false, error: 'Wrong email or password' };
  if (!email || !password) return fail;

  const cache = CacheService.getScriptCache();
  const failKey = 'fail_' + email;
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= MAX_FAILS) {
    return { ok: false, error: 'Too many wrong attempts. Try again in 15 minutes.' };
  }

  const u = findUser_(email);
  if (!u || !String(u.password).trim() || String(u.password).trim() !== password.trim()) {
    cache.put(failKey, String(fails + 1), LOCK_SECONDS);
    return fail;
  }
  if (!isActive_(u)) return { ok: false, error: 'Your access has been turned off. Contact your admin.' };
  cache.remove(failKey);

  purgeSessions_();
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  upsert_('Sessions', { token: token, email: email, expires: expires });
  log_(u.name, 'Signed in', email);
  return { ok: true, result: { token: token, user: publicUser_(u) } };
}

function logout_(token) {
  if (!token) return false;
  const sh = getSheet_('Sessions');
  const idx = findRow_(sh, token);
  if (idx) sh.deleteRow(idx);
  return true;
}

// The signed-in user for a token, or null if the token is unknown or expired,
// or the user has been deactivated.
function sessionUser_(token) {
  if (!token) return null;
  const s = readRows_('Sessions').find(r => r.token === String(token));
  if (!s || new Date(s.expires) < new Date()) return null;
  const u = findUser_(s.email);
  return u && isActive_(u) ? publicUser_(u) : null;
}

function findUser_(email) {
  email = String(email || '').trim().toLowerCase();
  return readRows_('Users').find(u => String(u.email).trim().toLowerCase() === email) || null;
}

function isActive_(u) {
  return /^(y|yes|true|1)$/i.test(String(u.active).trim());
}

function publicUser_(u) {
  return { email: String(u.email).trim().toLowerCase(), name: u.name, phone: u.phone };
}

function purgeSessions_() {
  const sh = getSheet_('Sessions');
  const last = sh.getLastRow();
  if (last < 2) return;
  const now = new Date();
  const rows = sh.getRange(2, 1, last - 1, 3).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i][0] || new Date(rows[i][2]) < now) sh.deleteRow(i + 2);
  }
}

// A record belongs to a user when its email matches, or (for rows with no email) its name.
function owns_(user, name, email) {
  const e = String(email || '').trim().toLowerCase();
  if (e) return e === user.email;
  return String(name || '').trim().toLowerCase() === String(user.name || '').trim().toLowerCase();
}

// ---------- actions ----------
function getAll_(user) {
  const pitch = { meta: { by: '', at: '' } };
  readRows_('Pitch').forEach(r => {
    pitch[r.key] = r.value;
    if (r.updatedAt > pitch.meta.at) pitch.meta = { by: r.updatedBy, at: r.updatedAt };
  });
  return {
    doctors: readRows_('Doctors').filter(d => owns_(user, d.addedBy, d.addedByEmail)),
    calls: readRows_('Calls').filter(c => owns_(user, c.by, c.byEmail)),
    plan: readRows_('Plan').filter(p => owns_(user, p.by)),
    objections: readRows_('Objections').filter(r => owns_(user, r.by, r.byEmail)),
    wins: readRows_('Wins').filter(r => owns_(user, r.by, r.byEmail)),
    insights: readRows_('Insights').filter(r => owns_(user, r.by, r.byEmail)),
    pitch: pitch,
    activity: readRows_('Activity').filter(a => owns_(user, a.by)).slice(-300).reverse()
  };
}

function saveDoctor_(d, user) {
  const by = user.name;
  if (!d.id) throw rejected_('Doctor id missing');
  const sh = getSheet_('Doctors');
  // An edit (a patch without "addedBy") for a doctor someone deleted meanwhile
  // must not bring back a half-empty row. Only a full "add" payload creates a row.
  const exists = findRow_(sh, d.id);
  if (!exists && !d.addedBy) return null;
  if (exists) {
    assertOwnsDoctor_(user, sh, exists);
    delete d.addedBy;
    delete d.addedByEmail;
    prepareStatus_(d, rowObj_(sh, 'Doctors', exists));
  } else {
    prepareStatus_(d, {});
    d.addedBy = user.name;
    d.addedByEmail = user.email;
    // Checked against the sheet itself, so a doctor a teammate just added is caught too.
    const digits = s => String(s || '').replace(/\D/g, '');
    const mobile = digits(d.mobile);
    const email = String(d.email || '').trim().toLowerCase();
    const dup = readRows_('Doctors').find(r =>
      (mobile && digits(r.mobile) === mobile) ||
      (email && String(r.email || '').trim().toLowerCase() === email));
    if (dup) throw rejected_(dup.name + ' already exists in the sheet (same phone/email), so it was not added again');
  }
  d.updatedBy = by;
  d.updatedAt = nowStr_();
  const res = upsert_('Doctors', d);
  if (res.created) {
    log_(by, 'Doctor added', res.row.name + ' (' + (res.row.dept || '—') + ') · ' + (res.row.status || 'New'));
  } else if (res.changes.length) {
    log_(by, 'Doctor updated', res.row.name + ': ' + res.changes.join('; '));
  }
  return res.row;
}

function assertOwnsDoctor_(user, sh, idx) {
  const h = SCHEMA.Doctors;
  const r = sh.getRange(idx, 1, 1, h.length).getValues()[0];
  if (!owns_(user, cell_(r[h.indexOf('addedBy')]), cell_(r[h.indexOf('addedByEmail')]))) {
    throw rejected_('This doctor belongs to another BD');
  }
}

function deleteDoctor_(d, user) {
  const by = user.name;
  const sh = getSheet_('Doctors');
  const idx = findRow_(sh, d.id);
  if (!idx) return false;
  assertOwnsDoctor_(user, sh, idx);
  const name = sh.getRange(idx, SCHEMA.Doctors.indexOf('name') + 1).getValue();
  sh.deleteRow(idx);
  log_(by, 'Doctor deleted', String(name));
  return true;
}

function logCall_(data, user) {
  const by = user.name;
  const c = data.call;
  if (!c || !c.id) throw rejected_('Call id missing');
  const doc = data.doctor;
  const docSh = getSheet_('Doctors');
  const docIdx = doc && doc.id ? findRow_(docSh, doc.id) : 0;
  if (docIdx) assertOwnsDoctor_(user, docSh, docIdx);
  const old = readRows_('Calls').find(r => r.id === String(c.id));
  if (old && !owns_(user, old.by, old.byEmail)) throw rejected_('This call belongs to another BD');
  c.by = user.name;
  c.byEmail = user.email;
  c.byPhone = user.phone;
  c.meaningful = c.meaningful === 'Y' || c.meaningful === 'N' ? c.meaningful : '';
  const res = upsert_('Calls', c);
  if (docIdx) {
    delete doc.addedBy;
    delete doc.addedByEmail;
    prepareStatus_(doc, rowObj_(docSh, 'Doctors', docIdx));
    doc.updatedBy = by;
    doc.updatedAt = nowStr_();
    upsert_('Doctors', doc);
  }
  // Learnings recorded with the call, one row per kind. The id comes from the call,
  // so a retried request updates the same rows.
  const noted = [];
  const base = { date: c.date, by: user.name, byEmail: user.email, callId: c.id, docId: c.docId, docName: c.docName };
  [['Objections', data.objection, 'objection', '-obj', 'objection noted'],
   ['Wins', data.win, null, '-win', 'what worked noted'],
   ['Insights', data.insight, 'note', '-ins', 'insight noted']].forEach(([tab, item, need, suffix, label]) => {
    if (!item) return;
    const row = { id: c.id + suffix };
    LEARNING_FIELDS[tab].forEach(k => { row[k] = String(item[k] || '').trim().slice(0, MAX_CELL); });
    const filled = need ? row[need] : LEARNING_FIELDS[tab].some(k => row[k]);
    if (!filled) return;
    upsert_(tab, Object.assign(row, base));
    noted.push(label);
  });
  if (res.created) {
    log_(by, 'Call logged', c.docName + ': ' + c.outcome + (c.next ? ' · next action ' + c.next : '') +
      (noted.length ? ' · ' + noted.join(', ') : ''));
  }
  return true;
}

// A BD may move a doctor between the early stages, but never to or from Onboarded:
// that is DigiDr's confirmation. Stage dates are set once and never overwritten.
function prepareStatus_(d, cur) {
  delete d.onboardedOn;
  const curStatus = cur.status || '';
  if (d.status === 'Onboarded' && curStatus !== 'Onboarded') d.status = 'Form submitted';
  if (curStatus === 'Onboarded') delete d.status;
  ['interestedOn', 'formOn'].forEach(k => {
    if (cur[k] || !d.status || !/^\d{4}-\d{2}-\d{2}$/.test(d[k] || '')) delete d[k];
  });
  if (d.status) Object.assign(d, stageDates_(d.status, Object.assign({}, cur, d)));
}

// Stage dates a status implies that the record does not have yet.
function stageDates_(status, cur) {
  const set = {};
  const day = today_();
  if (['Interested', 'Form submitted', 'Onboarded'].indexOf(status) >= 0 && !cur.interestedOn) set.interestedOn = day;
  if (['Form submitted', 'Onboarded'].indexOf(status) >= 0 && !cur.formOn) set.formOn = day;
  return set;
}

function rowObj_(sh, name, idx) {
  const h = SCHEMA[name];
  const v = sh.getRange(idx, 1, 1, h.length).getValues()[0];
  const o = {};
  h.forEach((k, i) => { o[k] = cell_(v[i]); });
  return o;
}

function addPlan_(p, user) {
  const by = user.name;
  if (!p.id) throw rejected_('Plan id missing');
  const old = readRows_('Plan').find(r => r.id === String(p.id));
  if (old && !owns_(user, old.by)) throw rejected_('This note belongs to another BD');
  p.by = by;
  p.createdAt = p.createdAt || nowStr_();
  const res = upsert_('Plan', p);
  if (res.created) log_(by, 'Plan note added', 'For ' + p.forDate + ': ' + p.text);
  return true;
}

function deletePlan_(p, user) {
  const by = user.name;
  const sh = getSheet_('Plan');
  const idx = findRow_(sh, p.id);
  if (!idx) return false;
  const owner = sh.getRange(idx, SCHEMA.Plan.indexOf('by') + 1).getValue();
  if (!owns_(user, cell_(owner))) throw rejected_('This note belongs to another BD');
  const text = sh.getRange(idx, SCHEMA.Plan.indexOf('text') + 1).getValue();
  sh.deleteRow(idx);
  log_(by, 'Plan note removed', String(text));
  return true;
}

function savePitch_(p, by) {
  const now = nowStr_();
  PITCH_KEYS.forEach(k => {
    let v = p[k];
    if (Array.isArray(v)) v = v.join('\n');
    upsert_('Pitch', { key: k, value: v || '', updatedBy: by, updatedAt: now });
  });
  log_(by, 'Pitch updated', 'About DigiDr content edited');
  return true;
}

function onboardDoctor_(d, user) {
  if (!d.id) throw rejected_('Onboarding id missing');
  if (!d.firstName || !d.email || !d.medicalSpecialty) {
    throw rejected_('Name, email and specialty are required');
  }
  if (findRow_(getSheet_('Onboarding'), d.id)) return true; // a retry of a saved form

  const list = v => (v || []).join(', ');
  const row = {
    id: d.id, submittedAt: nowStr_(), by: user.name, byEmail: user.email, doctorId: d.doctorId,
    name: d.name || d.firstName, email: d.email, phone: d.phone,
    specialty: d.medicalSpecialty, subSpecialty: list(d.medicalSubSpecialty), gender: d.gender,
    registrationCouncil: d.registrationCouncil, stateCouncil: d.stateCouncil, regdNo: d.mciRegdNo,
    registrationYear: d.registrationYear, yearsExperience: d.yearsExperience,
    qualifications: list(d.qualifications),
    fellowships: (d.fellowships || []).map(f => f.fellowship + (f.country ? ' (' + f.country + ')' : '')).join('; '),
    medicalInstitute: d.medicalInstitute, pincode: d.pincode, district: d.district, state: d.state,
    clinics: (d.clinicLocations || []).map(c => {
      const parts = [c.clinicName, c.clinicAddress, c.districtCity, c.state, c.pincode].filter(Boolean);
      return parts.length ? parts.join(', ') + (c.isDefault ? ' [primary]' : '') : '';
    }).filter(Boolean).join('\n'),
    about: d.aboutSection, termsAccepted: d.termsAccepted ? 'Y' : 'N',
    photoUrl: savePhoto_(d.profilePhoto, d.name || d.firstName, d.id)
  };
  Object.keys(row).forEach(k => { row[k] = String(row[k] || '').slice(0, MAX_CELL); });
  upsert_('Onboarding', row);
  log_(user.name, 'Doctor onboarded', row.name + ' (' + row.specialty + ')');
  return true;
}

function photoFolder_() {
  const found = DriveApp.getFoldersByName(PHOTO_FOLDER);
  return found.hasNext() ? found.next() : DriveApp.createFolder(PHOTO_FOLDER);
}

// Stores a data-URL image in Drive (private to the script owner) and returns its link.
function savePhoto_(dataUrl, name, id) {
  const m = /^data:image\/([\w.+-]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) return '';
  const known = { jpeg: 'jpg', 'svg+xml': 'svg', 'x-icon': 'ico', 'vnd.microsoft.icon': 'ico' };
  const fileName = name + ' - ' + id + '.' + (known[m[1]] || m[1].replace(/^x-/, ''));
  const folder = photoFolder_();
  const existing = folder.getFilesByName(fileName);
  if (existing.hasNext()) return existing.next().getUrl();
  return folder.createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], fileName)).getUrl();
}

// ---------- sheet helpers ----------
function getSheet_(name) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    const headers = SCHEMA[name];
    sh = ss.insertSheet(name);
    // Plain-text format so dates/phones are stored exactly as sent.
    sh.getRange(1, 1, sh.getMaxRows(), headers.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (!headersChecked_[name]) {
    // A tab made by an older version may lack newer columns: add their headers.
    const headers = SCHEMA[name];
    if (sh.getMaxColumns() < headers.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
    const row = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    headers.forEach((h, i) => {
      if (row[i] === '') sh.getRange(1, i + 1).setNumberFormat('@').setValue(h).setFontWeight('bold');
    });
  }
  headersChecked_[name] = true;
  return sh;
}
const headersChecked_ = {};

function readRows_(name) {
  const sh = getSheet_(name);
  const headers = SCHEMA[name];
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, headers.length).getValues()
    .filter(r => r.some(v => v !== ''))
    .map(r => {
      const o = {};
      headers.forEach((h, i) => { o[h] = cell_(r[i]); });
      return o;
    });
}

function findRow_(sh, id) {
  if (!id) return 0;
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === String(id)) return i + 2;
  }
  return 0;
}

// Insert or merge-update a row keyed by the first column. Only fields present
// in `obj` are changed, so two people editing different fields don't clobber each other.
function upsert_(name, obj) {
  const sh = getSheet_(name);
  const headers = SCHEMA[name];
  const idx = findRow_(sh, obj[headers[0]]);
  const current = {};
  if (idx) {
    const vals = sh.getRange(idx, 1, 1, headers.length).getValues()[0];
    headers.forEach((h, i) => { current[h] = cell_(vals[i]); });
  }
  const changes = [];
  const row = {};
  headers.forEach(h => {
    const has = Object.prototype.hasOwnProperty.call(obj, h) && obj[h] != null;
    row[h] = has ? String(obj[h]) : (current[h] || '');
    if (idx && has && row[h] !== (current[h] || '') && AUDIT_FIELDS.indexOf(h) < 0) {
      changes.push(h + ': ' + short_(current[h]) + ' → ' + short_(row[h]));
    }
  });
  const values = [headers.map(h => safe_(row[h]))];
  const target = idx || sh.getLastRow() + 1;
  sh.getRange(target, 1, 1, headers.length).setNumberFormat('@').setValues(values);
  return { created: !idx, row: row, changes: changes };
}

function log_(by, action, details) {
  const sh = getSheet_('Activity');
  sh.getRange(sh.getLastRow() + 1, 1, 1, 4).setNumberFormat('@')
    .setValues([[nowStr_(), safe_(by || '—'), action, safe_(details || '')]]);
}

// ---------- import of the old Google Form responses ----------
function importFormResponses_() {
  const ss = SpreadsheetApp.getActive();
  let imported = 0;
  ss.getSheets().forEach(sh => {
    if (SCHEMA[sh.getName()]) return;
    const values = sh.getDataRange().getValues();
    if (values.length < 2) return;
    const headers = values[0].map(String);
    if (headers.indexOf('Doctor Name') < 0) return;
    const get = (r, h) => headers.indexOf(h) >= 0 ? cell_(r[headers.indexOf(h)]) : '';

    values.slice(1).forEach((r, i) => {
      const name = get(r, 'Doctor Name');
      if (!name) return;
      const ts = r[headers.indexOf('Timestamp')];
      const day = isDate_(ts) ? Utilities.formatDate(ts, TZ, 'yyyy-MM-dd') : '';
      const id = 'form-' + sh.getSheetId() + '-' + (i + 2);

      if (get(r, 'Call Outcome')) {
        if (findRow_(getSheet_('Calls'), id)) return;
        const doc = readRows_('Doctors').filter(d => d.name.toLowerCase() === name.toLowerCase())[0];
        upsert_('Calls', {
          id: id, date: day, time: isDate_(ts) ? ts.toISOString() : '',
          docId: doc ? doc.id : '', docName: name, dept: get(r, 'Speciality'),
          outcome: get(r, 'Call Outcome'), notes: get(r, 'Call Notes'), next: get(r, 'Next Action Date'),
          by: get(r, 'BD Name'), byEmail: get(r, 'BD Email'), byPhone: get(r, 'BD Phone')
        });
      } else {
        if (findRow_(getSheet_('Doctors'), id)) return;
        upsert_('Doctors', {
          id: id, name: name, email: get(r, 'Doctor Email'), mobile: get(r, 'Doctor Mobile'),
          dept: get(r, 'Speciality'), status: get(r, 'Status') || 'New',
          followup: get(r, 'Follow-up Date'), remarks: get(r, 'Remarks'),
          addedBy: get(r, 'BD Name'), addedByEmail: get(r, 'BD Email'), addedOn: day
        });
      }
      imported++;
    });
  });
  return imported;
}

// ---------- small utils ----------
function cell_(v) {
  if (isDate_(v)) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  const s = v == null ? '' : String(v);
  return s.charAt(0) === "'" ? s.slice(1) : s;
}

// Prevent user text from being interpreted as a formula.
function safe_(s) {
  s = s == null ? '' : String(s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function short_(s) {
  s = s || '—';
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function nowStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v);
}
