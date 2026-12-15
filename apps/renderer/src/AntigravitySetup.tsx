import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { AntigravityLogin, AntigravityStatus } from "@cadrega/contracts";
import { ProviderMark } from "./ModelPicker";
import { Icon } from "./ui";
import { Button, Status } from "./settings/controls";
import { useT } from "./i18n";

export function AntigravitySetup({
  client,
  refresh,
  onConnected,
}: {
  client: Client;
  refresh: number;
  onConnected(): Promise<void>;
}) {
  const t = useT();
  const [status, setStatus] = useState<AntigravityStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const locked = useRef(false);
  const generation = useRef(0);
  const browserAttempt = useRef<string | null>(null);
  const notifyConnected = useRef(onConnected);
  notifyConnected.current = onConnected;
  const pending = status?.login?.status === "pending";
  const read = async () => {
    const revision = ++generation.current;
    const next = await client.request<AntigravityStatus>({
      method: "antigravity.status",
    });
    if (!mounted.current || generation.current !== revision) return;
    setStatus(next);
    return next;
  };
  const act = async (action: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      if (mounted.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    const revision = generation.current + 1;
    void read().catch((failure) => {
      if (mounted.current && generation.current === revision)
        setError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, [client, refresh]);
  useEffect(() => {
    const login = status?.login;
    if (
      login?.status !== "pending" ||
      !login.authUrl ||
      browserAttempt.current !== login.id ||
      !window.cadregaDesktop?.openAntigravityLogin
    )
      return;
    // OAuth is prepared asynchronously. Open only the attempt explicitly started
    // here, once its native URL arrives; reopening Settings must not open a tab.
    browserAttempt.current = null;
    void window.cadregaDesktop
      .openAntigravityLogin(login.authUrl)
      .catch((failure) => {
        if (mounted.current)
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
      });
  }, [status?.login]);
  useEffect(() => {
    const login = status?.login;
    if (login?.status !== "pending") return;
    let cancelled = false;
    let timer: number;
    const poll = async () => {
      try {
        const next = await client.request<AntigravityLogin>({
          method: "antigravity.loginStatus",
          id: login.id,
        });
        if (cancelled || !mounted.current) return;
        setError("");
        setStatus((current) =>
          current?.login?.id === login.id && current.login.status === "pending"
            ? { ...current, login: next }
            : current,
        );
        if (next.status !== "pending") {
          const checked = await read();
          if (checked?.state === "connected") await notifyConnected.current();
          return;
        }
      } catch (failure) {
        if (!cancelled && mounted.current)
          setError(
            failure instanceof Error ? failure.message : String(failure),
          );
      }
      // A temporary transport failure must not strand a live native login.
      if (!cancelled && mounted.current) timer = window.setTimeout(poll, 2000);
    };
    timer = window.setTimeout(poll, 2000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, status?.login?.id, status?.login?.status]);
  const login = status?.login;
  const detail = error || status?.error || login?.error;
  const connected = status?.state === "connected";
  const openLogin = async (url: string) => {
    await window.cadregaDesktop?.openAntigravityLogin?.(url);
  };
  const signIn = () =>
    void act(async () => {
      const attempt = await client.request<AntigravityLogin>({
        method: "antigravity.login",
      });
      if (!mounted.current) return;
      generation.current++;
      browserAttempt.current = attempt.status === "pending" ? attempt.id : null;
      setStatus((current) =>
        current
          ? {
              ...current,
              state: attempt.status === "pending" ? "connecting" : current.state,
              login: attempt,
            }
          : current,
      );
      if (attempt.status === "completed") {
        const checked = await read();
        if (checked?.state === "connected") await notifyConnected.current();
      }
    });
  return (
    <div className={`pvx-card is-plain${connected ? "" : " is-setup"}`} role="listitem" data-setting="antigravity">
      <span className="pvx-card-top">
        <span className="pvx-card-name">Antigravity</span>
        <ProviderMark provider="antigravity" brand />
      </span>
      <span className="pvx-card-say">
        {status?.version ? `${status.version} · ` : ""}
        {pending
          ? t("settings.antigravity.say.pending")
          : connected
            ? t("settings.antigravity.say.connected")
            : status?.installed
              ? t("settings.antigravity.say.signIn")
              : t("settings.antigravity.say.install")}
      </span>
      <span className="pvx-card-foot">
        {pending ? (
          <Status tone="pending">{t("settings.antigravity.signingIn")}</Status>
        ) : connected ? (
          <Status tone="on">{t("settings.antigravity.connected")}</Status>
        ) : (
          <Status tone="off">{t("settings.antigravity.notConnected")}</Status>
        )}
        <span className="pvx-card-actions">
          <Button
            variant="ghost"
            icon="stRefresh"
            aria-label={t("settings.antigravity.checkAgainLabel")}
            title={t("settings.antigravity.checkAgain")}
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const checked = await read();
                if (checked?.state === "connected") await notifyConnected.current();
              })
            }
          />
          {!status?.installed ? (
            <Button
              disabled={busy || !status}
              onClick={() =>
                void act(async () => {
                  await client.request({ method: "antigravity.install" });
                  await read();
                })
              }
            >
              {busy && status ? t("settings.antigravity.installing") : t("settings.antigravity.install")}
            </Button>
          ) : !pending && !connected ? (
            <Button icon="stSignIn" disabled={busy} onClick={signIn}>
              {t("settings.antigravity.signIn")}
            </Button>
          ) : null}
        </span>
      </span>
      {pending && login && (
        <div className="pvx-login">
          {login.authUrl && (
            <>
              <a
                className="st-button is-secondary"
                href={login.authUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  if (!window.cadregaDesktop?.openAntigravityLogin) return;
                  event.preventDefault();
                  void act(() => openLogin(login.authUrl!));
                }}
              >
                <Icon name="stExternal" />
                {t("settings.antigravity.reopen")}
              </a>
              <Button
                icon="stCopy"
                onClick={() => void act(() => navigator.clipboard.writeText(login.authUrl!))}
              >
                {t("settings.antigravity.copyLink")}
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                generation.current++;
                browserAttempt.current = null;
                await client.request({
                  method: "antigravity.cancelLogin",
                  id: login.id,
                });
                await read();
              })
            }
          >
            {t("common.cancel")}
          </Button>
        </div>
      )}
      {detail && (
        <p className="pv-row-alert" role="alert">
          {detail}
        </p>
      )}
    </div>
  );
}
