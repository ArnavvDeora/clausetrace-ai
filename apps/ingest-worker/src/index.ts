import { createRedis } from '@clausetrace/bus';
import { WavReplaySource } from './sources/wav-replay.js';
import { StubTranscriber, loadScript } from './transcribers/stub.js';
import { runIngest } from './pipeline.js';

const incidentId = process.env.INCIDENT_ID;
const wavPath = process.env.REPLAY_WAV;
const scriptPath = process.env.REPLAY_SCRIPT;

if (!incidentId || !wavPath || !scriptPath) {
  console.error('INCIDENT_ID, REPLAY_WAV and REPLAY_SCRIPT are required');
  process.exit(1);
}

const redis = createRedis();
const published = await runIngest({
  source: new WavReplaySource({ filePath: wavPath, speaker: null, realtime: true }),
  transcriber: new StubTranscriber(await loadScript(scriptPath)),
  redis,
  incidentId,
});

console.log(JSON.stringify({ msg: 'ingest complete', incidentId, published }));
await redis.quit();
