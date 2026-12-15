export const VERSION = '0.0.0';

export type { AgentOptions, AskOptions } from './agent.js';
export {
    type App,
    createApp,
    type ExposeOptions,
    type Middleware,
    type RouteHandler,
} from './app.js';
export { type Authenticator, bearer, type Rejected, type VerifyToken } from './auth.js';
export { type ClaudeConfig, claude } from './claude.js';
export { ConversationStore } from './conversation.js';
export { type Ctx, type DefineOp, type Op, op } from './op.js';
export { OpError } from './op-error.js';
export type {
    Message,
    Provider,
    ProviderRequest,
    Reply,
    ToolCall,
    ToolOutput,
} from './provider.js';
export { type Infer, type Issue, type JsonSchema, type Result, type Schema, s } from './schema.js';
