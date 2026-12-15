/**
 * What must not travel from one chat to a model that reads it later: keys,
 * tokens and passwords, recognised by their shape. A safety net for what was
 * pasted or printed, not a boundary: the shapes are known ones, and an agent
 * with a shell can read any file its account can.
 *
 * Written against code as much as against prose, and tried on a real history:
 * `token = getToken()`, `password: string` and `STORAGE_KEY = "tabs"` are not
 * secrets, so a name alone never masks.
 */
const PROVIDER_KEYS: [RegExp, string][] = [
  [/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g, "PRIVATE_KEY"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "AWS_KEY"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/g, "ANTHROPIC_KEY"],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, "API_KEY"],
  [/\bxai-[A-Za-z0-9]{20,}\b/g, "XAI_KEY"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "GOOGLE_KEY"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, "GITHUB_TOKEN"],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, "GITHUB_TOKEN"],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, "GITLAB_TOKEN"],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, "SLACK_TOKEN"],
  [/\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g, "STRIPE_KEY"],
  [/\bhf_[A-Za-z0-9]{30,}\b/g, "HUGGINGFACE_TOKEN"],
  [/\bnpm_[A-Za-z0-9]{30,}\b/g, "NPM_TOKEN"],
  [/\bsb(?:p|_secret)_[A-Za-z0-9_]{30,}\b/g, "SUPABASE_KEY"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, "JWT"],
];
/** The part before the value stays: it says what was there. */
const VALUES: RegExp[] = [
  /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  /(\baws_secret_access_key\b["']?\s*[:=]\s*["']?)[^\s"']+/gi,
  // A literal given to a password, never its type or a variable.
  /(\b(?:password|passwd|pwd)["']?\s*[:=]\s*["'])[^"'\n]{4,}(?=["'])/gi,
  /(--password[= ]\s*)(?!\$)\S+/gi,
  // A password inside a URL: scheme://user:password@host
  /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)[^/\s:@]{3,}(?=@)/gi,
];
/**
 * An environment variable or constant whose name ends in what it holds: `=`
 * with a bare value is a .env line, `:` needs a quote, or it is code. `_KEY`
 * alone says nothing (STORAGE_KEY), so the kind of key is part of the name.
 */
const NAMED =
  /(\b(?:[A-Z0-9]+_)*(?:API_?KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|SIGNING_KEY|ENCRYPTION_KEY|SERVICE_ROLE_KEY|AUTH_KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIALS?)["']?\s*(?:=\s*["']?|:\s*["']))(?![$<{(\[])([^\s"',;]{8,})/g;
/** A value that names something instead of holding it: another variable, a member, a call. */
const CODE_VALUE = /^(?:[A-Z][A-Z0-9_]*|[A-Za-z_$][\w$]*(?:\.[\w$]+)+\)?|.*\(.*)$/;
export function scrubSecrets(text: string): string {
  let out = text;
  for (const [pattern, label] of PROVIDER_KEYS) out = out.replace(pattern, `[REDACTED_${label}]`);
  for (const pattern of VALUES) out = out.replace(pattern, "$1[REDACTED]");
  return out.replace(NAMED, (whole, name: string, value: string) =>
    CODE_VALUE.test(value) ? whole : `${name}[REDACTED]`,
  );
}
