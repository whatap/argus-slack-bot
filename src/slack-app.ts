// Slack transport selection. The same handlers run over Socket Mode or signed HTTP.
import bolt from "@slack/bolt";
import type { AppOptions } from "@slack/bolt";

export const SLACK_BOT_SCOPES = ["app_mentions:read", "chat:write", "im:history", "commands"];

/** 슬래시 명령으로도 받는 명령. 이름은 `/<prefix>-<kind>` 이고, Slack 앱 설정에 같은 이름으로 등록해야 입력창 목록에 뜬다. */
export const SLACK_COMMAND_KINDS = ["login", "whoami", "logout", "help"] as const;
export type SlackCommandKind = (typeof SLACK_COMMAND_KINDS)[number];

export function slashCommandName(prefix: string, kind: SlackCommandKind): string {
  return `/${prefix}-${kind}`;
}

export interface SlackSettings {
  transport: "socket" | "http";
  multiWorkspace: boolean;
  botToken: string;
  appToken?: string;
  signingSecret?: string;
  clientId?: string;
  clientSecret?: string;
  stateSecret?: string;
  publicUrl?: string;
  appId: string;
  port: number;
  listenHost: string;
  /** 슬래시 명령 이름의 앞부분(`/<prefix>-login`). 한 워크스페이스에 이 봇의 앱이 둘이면 서로 달라야 한다. */
  commandPrefix: string;
}

export function loadSlackSettings(env: Record<string, string | undefined>): SlackSettings {
  const transport = env.SLACK_TRANSPORT || "socket";
  if (transport !== "http" && transport !== "socket") {
    throw new Error("SLACK_TRANSPORT 는 socket 또는 http 이어야 해요");
  }
  if (transport === "http" && !env.SLACK_SIGNING_SECRET) {
    throw new Error("HTTP 수신에는 SLACK_SIGNING_SECRET 이 필요해요");
  }
  if (transport === "socket" && !env.SLACK_APP_TOKEN) {
    throw new Error("Socket Mode 에는 SLACK_APP_TOKEN 이 필요해요");
  }
  const multiWorkspace = !!(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET &&
    env.SLACK_STATE_SECRET && env.SLACK_SIGNING_SECRET);
  if (transport === "http" && !multiWorkspace &&
      [env.SLACK_CLIENT_ID, env.SLACK_CLIENT_SECRET, env.SLACK_STATE_SECRET].some(Boolean)) {
    throw new Error("Slack OAuth 설정이 일부만 있어요: CLIENT_ID, CLIENT_SECRET, STATE_SECRET 을 모두 설정하세요");
  }
  if (transport === "http" && multiWorkspace) {
    if (!env.SLACK_TOKENS_ENCRYPTION_KEY) {
      throw new Error("공개 설치 토큰 저장에는 SLACK_TOKENS_ENCRYPTION_KEY 가 필요해요");
    }
    if (!env.SLACK_PUBLIC_URL) {
      throw new Error("공개 HTTP 설치에는 SLACK_PUBLIC_URL 이 필요해요");
    }
  }
  if (!multiWorkspace && !env.SLACK_BOT_TOKEN) {
    throw new Error("SLACK_BOT_TOKEN 이 필요해요");
  }
  let publicUrl: string | undefined;
  if (env.SLACK_PUBLIC_URL) {
    let url: URL;
    try { url = new URL(env.SLACK_PUBLIC_URL); } catch {
      throw new Error("SLACK_PUBLIC_URL 은 올바른 HTTPS origin 이어야 해요");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("SLACK_PUBLIC_URL 은 경로·query·자격증명 없는 HTTPS origin 이어야 해요");
    }
    publicUrl = url.origin;
  }
  // Slack 명령 이름은 소문자·숫자·`-`·`_` 만 쓰고 `/` 포함 32자까지다. 가장 긴 이름이 `/<prefix>-logout` 이다.
  const commandPrefix = env.SLACK_COMMAND_PREFIX || "whatap";
  if (!/^[a-z0-9][a-z0-9_-]{0,23}$/.test(commandPrefix)) {
    throw new Error("SLACK_COMMAND_PREFIX 는 소문자·숫자로 시작하는 24자 이하(소문자, 숫자, -, _)여야 해요");
  }
  const port = Number(env.SLACK_HTTP_PORT || env.SLACK_OAUTH_PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SLACK_HTTP_PORT (또는 SLACK_OAUTH_PORT) 는 1~65535 정수여야 해요");
  }
  return {
    transport,
    multiWorkspace,
    botToken: env.SLACK_BOT_TOKEN ?? "",
    appToken: env.SLACK_APP_TOKEN,
    signingSecret: env.SLACK_SIGNING_SECRET,
    clientId: env.SLACK_CLIENT_ID,
    clientSecret: env.SLACK_CLIENT_SECRET,
    stateSecret: env.SLACK_STATE_SECRET,
    publicUrl,
    appId: env.SLACK_APP_ID || "A0AFUKNJ5SS",
    port,
    listenHost: env.SLACK_LISTEN_HOST || "127.0.0.1",
    commandPrefix,
  };
}

type SlackAppDeps = Pick<AppOptions, "clientOptions" | "customRoutes" | "installationStore" | "logLevel">;

export function slackAppOptions(
  settings: SlackSettings,
  deps: SlackAppDeps = {},
): AppOptions {
  if (settings.multiWorkspace && !deps.installationStore) {
    throw new Error("multi-workspace 모드에는 영속 installationStore 가 필요해요");
  }
  const slackReturnUrl = (teamId?: string) => {
    const url = new URL("https://slack.com/app_redirect");
    url.searchParams.set("app", settings.appId);
    if (teamId) url.searchParams.set("team", teamId);
    return url.toString();
  };
  return {
    ...(settings.multiWorkspace ? {
      clientId: settings.clientId,
      clientSecret: settings.clientSecret,
      stateSecret: settings.stateSecret,
      signingSecret: settings.signingSecret,
      installationStore: deps.installationStore,
      scopes: [...SLACK_BOT_SCOPES],
      redirectUri: settings.publicUrl ? `${settings.publicUrl}/slack/oauth_redirect` : undefined,
      installerOptions: {
        port: settings.port,
        installPath: "/slack/install",
        redirectUriPath: "/slack/oauth_redirect",
        directInstall: true,
        stateVerification: true,
        callbackOptions: {
          success: (installation, _options, _req, res) => {
            res.writeHead(302, { Location: slackReturnUrl(installation.team?.id) });
            res.end();
          },
          failure: (_error, _options, _req, res) => {
            res.writeHead(302, { Location: slackReturnUrl() });
            res.end();
          },
        },
      },
    } : { token: settings.botToken }),
    socketMode: settings.transport === "socket",
    // Socket Mode 에서도 안내 페이지(customRoutes)용 HTTP 서버가 뜬다. 포트를 넘기지 않으면 Bolt 기본값 3000 에
    // 묶여, 한 장비에서 두 번째 봇이 뜨지 못한다. (multi-workspace 는 위 installerOptions.port 가 우선한다.)
    ...(settings.transport === "socket" ? { appToken: settings.appToken, port: settings.port } : {
      signingSecret: settings.signingSecret,
      endpoints: "/slack/events",
      port: settings.port,
      signatureVerification: true,
      processBeforeResponse: false,
    }),
    clientOptions: deps.clientOptions,
    customRoutes: deps.customRoutes,
    logLevel: deps.logLevel ?? bolt.LogLevel.INFO,
    // app.error 처리기가 실패한 이벤트의 body(채널·workspace)를 받게 한다.
    extendedErrorHandler: true,
  };
}

export function createSlackApp(settings: SlackSettings, deps: SlackAppDeps = {}) {
  return new bolt.App(slackAppOptions(settings, deps));
}
