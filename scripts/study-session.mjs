// Opens and closes a study session (§7.6), printing the URL to hand the participant.
// The session id travels in the query string, so every event the participant
// generates is recorded against it without anybody typing a timestamp.
//
// Usage:
//   node scripts/study-session.mjs --participant p07 --condition control --scenario A
//   node scripts/study-session.mjs --finish <session-id> --confidence 4 --sus 72.5
const API_URL = process.env.API_URL ?? 'http://localhost:8080';
const WEB_URL = process.env.WEB_URL ?? 'http://localhost:5173';

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};

const finishing = flag('finish');

if (finishing !== undefined) {
  const confidence = flag('confidence');
  const sus = flag('sus');

  const res = await fetch(`${API_URL}/api/study/sessions/${finishing}/finish`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      confidence: confidence === undefined ? null : Number(confidence),
      susScore: sus === undefined ? null : Number(sus),
    }),
  });

  if (!res.ok) {
    console.error(`could not finish the session: ${res.status}`);
    process.exit(1);
  }
  console.log('session closed');
  process.exit(0);
}

const participant = flag('participant');
const condition = flag('condition');
const scenario = flag('scenario');

if (participant === undefined || condition === undefined || scenario === undefined) {
  console.error('usage: --participant p07 --condition control|treatment --scenario A|B');
  process.exit(2);
}

const res = await fetch(`${API_URL}/api/study/sessions`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ participant, condition, scenario }),
});

if (!res.ok) {
  console.error(`could not open the session: ${res.status}`);
  process.exit(1);
}

const { id } = await res.json();

// The clock started when the row was written, so hand this over promptly.
const url =
  condition === 'control'
    ? `${WEB_URL}/?mode=search&session=${id}`
    : `${WEB_URL}/?session=${id}`;

console.log(`\nsession   ${id}`);
console.log(`condition ${condition}, scenario ${scenario}`);
console.log(`\n  ${url}\n`);
console.log('The clock is running. Finish with:');
console.log(`  node scripts/study-session.mjs --finish ${id} --confidence <1-5> [--sus <0-100>]`);
