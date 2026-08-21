import { statusForLevel, type PipelineHealthEvent } from '@clausetrace/shared';
import type { AsrHealth } from '@clausetrace/bus';

/** §5.4 level 4: ASR down. The transcript stops; everything already on screen stays. */
const ASR_DOWN_LEVEL = 4;

/**
 * The ingest worker owns the transcriber and is the only process that knows the audio
 * stopped; the api is the only one that can tell the room. This is the translation
 * between the two, kept pure so the consumer loop has nothing in it worth testing.
 */
export function asrHealthEvent(report: AsrHealth, seq: string): PipelineHealthEvent {
  const degradeLevel = report.status === 'DOWN' ? ASR_DOWN_LEVEL : 0;
  return {
    type: 'pipeline:health',
    incidentId: report.incidentId,
    seq,
    stage: 'asr',
    status: statusForLevel(degradeLevel),
    degradeLevel,
  };
}
