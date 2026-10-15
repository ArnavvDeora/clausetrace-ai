import type { BotCommand, BotReply } from './commands.js';

export interface CommandGatewayPort {
  /** Registers the slash commands and routes every invocation to `handle`. */
  serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void>;
}
