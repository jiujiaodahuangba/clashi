/**
 * Dedicated selector group name for independent AI exit routing
 * (Antigravity / Codex / OpenAI / Gemini / GitHub).
 */
export const AI_GROUP_NAME = 'AI 专用';

/**
 * Delay / reachability probe URL for the AI 专用 group.
 * Any HTTP response (including 401/403) proves TCP+TLS reachability to OpenAI's API,
 * avoiding false positives where gstatic.com is fast but OpenAI is blocked or timing out.
 */
export const AI_DELAY_TEST_URL = 'https://api.openai.com/v1/models';

/**
 * Codex / OpenAI / ChatGPT: strongly bound to the AI group.
 * Includes telemetry / feature-flag endpoints that Codex hits at startup and login
 * (when these leak to a different exit, startup or sign-in stalls).
 */
export const CODEX_DOMAINS: string[] = [
  'openai.com', // api.openai.com, auth.openai.com, chat.openai.com ...
  'chatgpt.com', // chatgpt.com, ws.chatgpt.com, files.oaiusercontent ...
  'oaistatic.com',
  'oaiusercontent.com',
  'openaiapi-site.azureedge.net',
  'sentry.io', // error reporting used by Codex / ChatGPT clients
  'statsig.com', // feature flags / experiments
  'statsigapi.net',
  'featuregates.org',
  'intercom.io', // ChatGPT support widget
];

/**
 * Antigravity (Google AI / Cloud Code / Gemini): only the AI-specific endpoints.
 * Broad Google domains (google.com, gstatic.com, googleusercontent.com, gvt1/gvt2) are
 * intentionally NOT bound here, otherwise normal browsing / YouTube would occupy the AI exit.
 */
export const ANTIGRAVITY_DOMAINS: string[] = [
  'antigravity.google',
  'cloudcode-pa.googleapis.com',
  'daily-cloudcode-pa.sandbox.googleapis.com',
  'generativelanguage.googleapis.com',
  'aistudio.google.com',
  'ai.google.dev',
  'deepmind.google',
  'deepmind.com',
  'accounts.google.com', // Antigravity / Gemini sign-in
  'oauth2.googleapis.com',
  'googleapis.com', // remaining Google API endpoints used by the IDE
];

/** Companion developer services (login, git operations, other AI APIs). */
export const COMPANION_DOMAINS: string[] = [
  'anthropic.com',
  'claude.ai',
  'github.com',
  'githubusercontent.com',
];

/** Single source of truth for AI-group routing (consumed by both Mihomo & sing-box). */
export const AI_OPTIMIZE_DOMAINS: string[] = Array.from(
  new Set([...CODEX_DOMAINS, ...ANTIGRAVITY_DOMAINS, ...COMPANION_DOMAINS])
);
