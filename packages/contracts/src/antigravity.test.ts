import { expect, it } from "vitest";
import { antigravityLoginUrl } from "./antigravity";
import { questionsAnswered } from "./questions";
const url =
  "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=nonce&redirect_uri=http%3A%2F%2F127.0.0.1%3A38131%2Fcallback";
/** What `agy acp` 1.5.25 asked when probed with an empty profile (PKCE values shortened). */
const cli =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=fixture.apps.googleusercontent.com&code_challenge=c&code_challenge_method=S256&prompt=consent&redirect_uri=http%3A%2F%2Flocalhost%3A60954%2Fauth%2Fcallback&response_type=code&scope=openid&state=nonce";
it("accepts only native Google OAuth with one state and a loopback callback", () => {
  expect(antigravityLoginUrl(url)).toBe(url);
  expect(antigravityLoginUrl(cli)).toBe(cli);
  for (const invalid of [
    url.replace("accounts.google.com", "evil.invalid"),
    url.replace("127.0.0.1", "evil.invalid"),
    url.replace("http%3A", "https%3A"),
    url + "&state=second",
    url + "&response_type=token",
    url + "#fragment",
    url.replace("/o/oauth2/v2/auth", "/o/oauth2/v3/auth"),
    url.replace("/o/oauth2/v2/auth", "/signin/oauth"),
    url.replace("38131", "80"),
    cli.replace("localhost%3A60954", "localhost"),
    cli.replace("localhost", "localhost.evil.invalid"),
    cli.replace("%2Fauth%2Fcallback", "%2Fauth%2Fcallback%3Fnext%3Dhttps%3A%2F%2Fevil.invalid"),
    cli.replace("state=nonce", "state="),
    cli.replace("https://accounts.google.com", "http://accounts.google.com"),
    "javascript:alert(1)",
    "file:///etc/passwd",
  ])
    expect(() => antigravityLoginUrl(invalid), invalid).toThrow();
});
it("accepts only the official Antigravity code callback", () => {
  const page = new URL(cli);
  const callback = "https://antigravity.google/oauth-callback";
  page.searchParams.set("redirect_uri", callback);
  expect(antigravityLoginUrl(page.href)).toBe(page.href);
  for (const invalid of [callback + "?next=evil", callback + "/other", callback.replace("google", "google.invalid"), callback.replace("https", "http")]) {
    page.searchParams.set("redirect_uri", invalid);
    expect(() => antigravityLoginUrl(page.href)).toThrow();
  }
});
it("enforces fixed choices without changing existing free-text questions", () => {
  const question = {
    id: "q",
    question: "Choose",
    options: ["A", "B"],
    allowCustomAnswer: false,
  };
  expect(questionsAnswered([question], { q: "A" })).toBe(true);
  expect(questionsAnswered([question], { q: "other" })).toBe(false);
  expect(
    questionsAnswered([{ ...question, allowCustomAnswer: undefined }], {
      q: "other",
    }),
  ).toBe(true);
});
