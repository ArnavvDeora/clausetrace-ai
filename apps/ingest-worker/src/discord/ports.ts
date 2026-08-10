export interface SpeakerAudio {
  userId: string;
  displayName: string;
  /** 48 kHz 16-bit stereo PCM, as Discord delivers it after Opus decode. */
  pcm: AsyncIterable<Buffer>;
}

export interface VoiceReceiverPort {
  join(channelId: string): Promise<void>;
  leave(): Promise<void>;
  /** Yields once per speaker, when they first transmit. */
  speakers(): AsyncIterable<SpeakerAudio>;
}

export interface AnnouncerPort {
  /** Posts a text message to a channel; returns the message id. */
  announce(channelId: string, text: string): Promise<string>;
}
