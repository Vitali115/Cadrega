import { expect, it } from "vitest";
import { scrubSecrets } from "./secrets";

const key = "abcdefghijklmnopqrstuvwxyz123456";
it.each([
  ["AWS=AKIA1234567890ABCDEF", "AWS=[REDACTED_AWS_KEY]"],
  [`il token è sk-${key}, usalo`, "il token è [REDACTED_API_KEY], usalo"],
  [`sk-proj-${key}_-XY`, "[REDACTED_API_KEY]"],
  [`sk-ant-api03-${key}`, "[REDACTED_ANTHROPIC_KEY]"],
  [`xai-${key}`, "[REDACTED_XAI_KEY]"],
  [`AIza${key}abc`, "[REDACTED_GOOGLE_KEY]"],
  [`ghp_${key}abcd`, "[REDACTED_GITHUB_TOKEN]"],
  [`github_pat_${key}_${key}`, "[REDACTED_GITHUB_TOKEN]"],
  [`glpat-${key}`, "[REDACTED_GITLAB_TOKEN]"],
  [`xoxb-1234-5678-${key}`, "[REDACTED_SLACK_TOKEN]"],
  [`sk_live_${key}`, "[REDACTED_STRIPE_KEY]"],
  [`hf_${key}`, "[REDACTED_HUGGINGFACE_TOKEN]"],
  [`eyJhbGciOiJI.eyJzdWIiOiIx.${key}`, "[REDACTED_JWT]"],
  ["-----BEGIN RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----", "[REDACTED_PRIVATE_KEY]"],
  ["-----BEGIN OPENSSH PRIVATE KEY-----\ntruncated, no end", "[REDACTED_PRIVATE_KEY]"],
  [`Authorization: Bearer ${key}`, "Authorization: Bearer [REDACTED]"],
  [`"Authorization":"Bearer ${key}"`, '"Authorization":"Bearer [REDACTED]"'],
  [`aws_secret_access_key = ${key}`, "aws_secret_access_key = [REDACTED]"],
  [`OPENAI_API_KEY=${key}`, "OPENAI_API_KEY=[REDACTED]"],
  [`export CADREGA_HISTORY_TOKEN="${key}"`, 'export CADREGA_HISTORY_TOKEN="[REDACTED]"'],
  [`{"DB_PASSWORD":"hunter2hunter2"}`, '{"DB_PASSWORD":"[REDACTED]"}'],
  [`CRON_SECRET="${key}"`, 'CRON_SECRET="[REDACTED]"'],
  [`ABLY_API_KEY=${key}`, "ABLY_API_KEY=[REDACTED]"],
  [`542\tVAPID_PRIVATE_KEY=${key}`, "542\tVAPID_PRIVATE_KEY=[REDACTED]"],
  [`set CLAUDE_CODE_OAUTH_TOKEN=${key}`, "set CLAUDE_CODE_OAUTH_TOKEN=[REDACTED]"],
  [`AWS_SECRET_ACCESS_KEY=${key}`, "AWS_SECRET_ACCESS_KEY=[REDACTED]"],
  [`MICROSOFT_TOKEN_ENCRYPTION_KEY = "${key}"`, 'MICROSOFT_TOKEN_ENCRYPTION_KEY = "[REDACTED]"'],
  [`password: "hunter22"`, 'password: "[REDACTED]"'],
  [`psql --password=hunter2`, "psql --password=[REDACTED]"],
  ["postgres://admin:hunter22@db.example.com:5432/app", "postgres://admin:[REDACTED]@db.example.com:5432/app"],
])("masks %s", (input, output) => {
  expect(scrubSecrets(input)).toBe(output);
  // Reading a page twice never changes it again.
  expect(scrubSecrets(output)).toBe(output);
});
it.each([
  "sk-tch gho_test123_short github_pat_short",
  "risk-assessment-and-mitigation-plan-for-the-quarter",
  "task-abcdefghijklmnopqrstuvwxyz123456",
  "const token = getToken();",
  "password: string,",
  "password = input.value",
  'const password = "";',
  "MAX_TOKENS=100",
  "TOKEN_LIMIT=5000",
  "API_KEY=$API_KEY",
  "OPENAI_API_KEY=<your-key>",
  'API_KEY="${API_KEY}"',
  "apiKey: process.env.OPENAI_API_KEY,",
  "https://example.com:8080/path@v2",
  "git@github.com:owner/repo.git",
  "abcdef0123456789abcdef0123456789abcdef01",
  "26225e56-8a77-4bfc-95b4-2e60bec8f2aa",
  "bearer of bad news",
  "Il contratto di noleggio è scaduto: password dimenticata.",
  // Seen in a real history: constants and code, not secrets.
  'const STORAGE_KEY = "cadrega-tabs";',
  'const PINNED_KEY = "cadrega.pinned.chats"',
  "const SECRET_PATTERNS: SecretPattern[] = [",
  "...(browser ? { CADREGA_BROWSER_TOKEN: browser.access.token } : {})",
  'const GATEWAY_TOKEN_ENV = "CADREGA_GATEWAY_TOKEN"',
  'const GATEWAY_TOKEN = "CADREGA_GATEWAY_TOKEN"',
  "VAPID_PUBLIC_KEY=BNabcdefghijklmnop",
  "process.env.CRON_SECRET = process.env.OTHER_SECRET;",
  "TOKEN=$(cat ~/.token)",
])("leaves %s alone", (input) => {
  expect(scrubSecrets(input)).toBe(input);
});
