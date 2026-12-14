// src/humanize.ts
//
// 에러 → 사용자 친화 메시지 매핑. argus / WhaTap 측 에러 패턴별로 명확한
// 복구 가이드 함께 안내. 매칭 안 되는 케이스는 raw message + :warning: fallback.
//
// 분리한 이유: index.ts 안에 두면 unit test 어려움. 별도 파일이라
// node --test 로 잘 테스트됨. 새 패턴 추가 시 humanize.test.ts 도 같이 갱신.

export interface HumanizeOptions {
  /** 와탭 로그인(OAuth) 모드. 인증 오류를 cookie/register 대신 login 으로 안내한다. */
  whatapLogin?: boolean;
}

export function humanizeError(err: unknown, opts: HumanizeOptions = {}): string {
  const msg = err instanceof Error ? err.message : String(err);

  // argus /v1/chat error (status) — argusDirect 경로
  const argusHttp = msg.match(/argus \/v1\/(?:chat|agent) error \((\d{3})\)/);
  if (argusHttp) {
    const status = Number(argusHttp[1]);
    if (opts.whatapLogin && status === 401) {
      return (
        ":lock: *WhaTap AI 인증 실패 (401)* WhaTap AI가 와탭 로그인 토큰을 받지 않았어요.\n" +
        "`login` 으로 다시 연결해도 같으면 운영자에게 알리세요."
      );
    }
    if (opts.whatapLogin && status === 403) {
      return ":no_entry: *WhaTap AI 권한 없음 (403)* 내 와탭 계정으로는 볼 수 없는 요청이에요.";
    }
    if (status === 401) {
      return (
        ":lock: *WhaTap AI 인증 실패 (401)* — cookie 만료/미등록.\n" +
        "DM 으로 `cookie <JSESSIONID=...>` 갱신 후 다시 질문해 주세요."
      );
    }
    if (status === 403) {
      return (
        ":no_entry: *WhaTap AI 권한 없음 (403)* — 이 pcode 접근 불가 또는 cookie 무효.\n" +
        "다른 cookie 로 재시도하거나 운영자에게 권한 확인 요청."
      );
    }
    if (status === 404) {
      return ":mag: *WhaTap AI 404* — 엔드포인트 없음. 봇/WhaTap AI 버전 mismatch 가능성.";
    }
    if (status >= 500) {
      return `:rotating_light: *WhaTap AI 서버 에러 (${status})* — 일시 장애. 잠시 후 재시도하거나 운영자에게 알림.`;
    }
  }

  // 봇이 기다리다 끊은 경우 (argus-direct.ts 의 ArgusTimeoutError: `argus timeout [idle|total] after Ns`).
  // 권한이 막힌 것이 아니라 답이 늦은 것이라, 얼마나 기다렸는지와 다시 묻는 법을 알려 준다.
  const argusTimeout = msg.match(/argus timeout \[(idle|total)\] after (\d+)s/);
  if (argusTimeout) {
    const secs = Number(argusTimeout[2]);
    const waited = secs >= 60 ? `${Math.round(secs / 60)}분` : `${secs}초`;
    if (argusTimeout[1] === "total") {
      return `:hourglass_flowing_sand: *답이 ${waited} 안에 끝나지 않아 기다리기를 멈췄어요.* 프로젝트와 조건을 한 번에 적어 다시 질문해 주세요.`;
    }
    return (
      `:hourglass_flowing_sand: *WhaTap AI가 ${waited} 동안 응답이 없어 기다리기를 멈췄어요.* 잠시 후 다시 질문해 주세요.\n` +
      "여러 번 해도 같으면 운영자에게 알려 주세요."
    );
  }

  // argus 가 SSE 로 알려 준 오류 (argus-direct.ts 의 ArgusStreamError: `argus error [CODE]: 문구`).
  // 어느 모델을 쓰는지는 argus 만 안다. 아래 Anthropic 분기는 봇이 Claude 를 직접 부르는 경로의 것이라,
  // 여기서 먼저 받지 않으면 argus 의 오류에도 "Anthropic" 이 붙는다.
  const argusStream = msg.match(/argus error \[([A-Z_]+)\]/);
  if (argusStream) {
    const code = argusStream[1];
    if (code === "RATE_LIMITED") {
      // argus 는 429·rate limit 과 함께 모델 계정의 한도·잔액 소진(quota)도 이 코드로 보낸다.
      // 뒤쪽은 기다려도 풀리지 않으므로 운영자에게 알리는 길을 같이 안내한다.
      return (
        ":hourglass_flowing_sand: *AI 답변을 받지 못했어요 (RATE_LIMITED)* WhaTap AI가 쓰는 AI 모델이 요청을 받지 않았어요. 잠시 후 다시 질문해 주세요.\n" +
        "여러 번 해도 같으면 모델 사용 한도가 찬 것일 수 있으니 운영자에게 알려 주세요."
      );
    }
    if (code === "OVERLOADED") {
      return ":hourglass_flowing_sand: *AI 답변을 받지 못했어요 (OVERLOADED)* WhaTap AI가 쓰는 AI 모델이 혼잡해요. 잠시 후 다시 질문해 주세요.";
    }
  }

  // [F] Invalid token — WHATAP_API_TOKEN 만료/무효 (api.whatap.io 응답)
  if (/\[F\] Invalid token|Invalid.*WhaTap.*token/i.test(msg)) {
    return (
      ":key: *WhaTap API token 만료/무효*\n" +
      "WhaTap Console → 계정 설정 → API Token 에서 새로 발급 후 " +
      "DM 으로 `register <new-token>` 보내주세요."
    );
  }

  // 네트워크 / 도달 불가
  if (
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|socket hang up/i.test(msg)
  ) {
    return (
      `:satellite_antenna: *WhaTap AI 도달 불가* — 네트워크 또는 봇/WhaTap AI 호스트 문제.\n` +
      `운영자에게 알림: \`${msg}\``
    );
  }

  // MCP 자식 프로세스 에러
  if (/MCP|stdio|spawn/i.test(msg)) {
    return (
      `:gear: *whatap-mcp 자식 프로세스 에러* — 봇 재기동 후에도 반복되면 운영자에게 알림.\n` +
      `\`${msg}\``
    );
  }

  // Anthropic API 에러
  if (/anthropic|rate.?limit|429|overloaded/i.test(msg)) {
    return (
      `:hourglass_flowing_sand: *Anthropic API 부하* — 잠시 후 재시도해 주세요.\n` +
      `\`${msg}\``
    );
  }

  // 그 외 — 원본 메시지 + 디버그 hint
  return `:warning: WhaTap AI 호출 실패: \`${msg}\``;
}
