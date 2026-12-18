// Adapted from openpickle (https://github.com/junhoyeo/openpickle, MIT License, see LICENSE).
// Compiled from TypeScript to plain ESM JavaScript so it runs on Node.js 18/20 without a TypeScript loader.
import { randomUUID, getRandomValues } from "node:crypto";
import { kakaoAuthorize, exchangeKakaoCode } from "./kakao.mjs";
import { SseParser, toPickleEvent } from "./events.mjs";
export const DEFAULT_BASE_URL = "https://character-api-prod.picklemem.com";
export const IOS_PROFILE = {
    appVersion: "1.1.19",
    appBuild: "202611071128",
    platform: "ios",
    userAgent: "Pickle/202611071128 CFNetwork/3860.700.1 Darwin/25.6.0",
    language: "en",
    languageSource: "device_language",
    acceptLanguage: "en-US,en;q=0.9",
    storefrontCountry: "KOR",
    deviceRegion: "KR",
    timezone: "Asia/Seoul",
    vocabulary: "6d926b057792cf46",
};
export class PickleApiError extends Error {
    method;
    path;
    status;
    body;
    detail;
    constructor(method, path, status, body) {
        const detail = body?.detail;
        super(`${method} ${path} failed with ${status}${typeof detail === "string" ? `: ${detail}` : ""}`);
        this.name = "PickleApiError";
        this.method = method;
        this.path = path;
        this.status = status;
        this.body = body;
        this.detail = typeof detail === "string" ? detail : undefined;
    }
}
const ALL_SOCIAL_SCOPES = ["activity", "blocked", "friends", "invite", "requests"];
function needsRefresh(exp) {
    return !(exp - 60 > Date.now() / 1000);
}
export class PickleClient {
    baseUrl;
    profile;
    deviceId;
    launchId;
    credentials;
    fetchImpl;
    sessionAccess;
    sessionRotation;
    unsavedRotation;
    constructor(options = {}) {
        this.credentials = options.loginSession
            ? { loginSession: { ...options.loginSession } }
            : options.accessToken !== undefined
                ? { accessToken: options.accessToken }
                : {};
        this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
        this.profile = { ...IOS_PROFILE, ...options.profile };
        this.deviceId = options.deviceId ?? randomUUID().toUpperCase();
        this.launchId = options.launchId ?? randomUUID();
        this.fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
    }
    requestPhoneCode(phone, options = {}) {
        return this.request("POST", "/api/login-sessions/phone-code", {
            auth: "app",
            body: { phone, region: options.region ?? this.profile.deviceRegion, carrier: options.carrier },
            headers: this.signInHeaders(),
        });
    }
    verifyPhoneCode(pendingId, code) {
        return this.request("POST", "/api/login-sessions", {
            auth: "app",
            body: { pending_id: pendingId, code, kind: "phone_code" },
            headers: this.signInHeaders(),
        });
    }
    requestKakaoAuthorizeUrl(config) {
        return kakaoAuthorize(config);
    }
    exchangeKakaoCode(code, verifier, config) {
        return exchangeKakaoCode(this.fetchImpl, code, verifier, config);
    }
    loginWithKakaoIdToken(idToken) {
        return this.request("POST", "/api/login-sessions", {
            auth: "app", body: { provider: "kakao", kind: "id_token", id_token: idToken },
            headers: this.signInHeaders(), signal: AbortSignal.timeout(30_000),
        });
    }
    refreshLoginSession(loginSessionToken) {
        return this.request("POST", "/api/login-sessions/refresh", {
            auth: "app",
            body: { login_session_token: loginSessionToken },
            headers: { ...this.signInHeaders(), "X-Pickle-Login-Session-Rotation": "1" },
        });
    }
    registerAccount() {
        return this.request("POST", "/api/account/register", {
            headers: {
                "X-Pickle-Onboarding-Flow": "4",
                "X-Client-Timezone": this.profile.timezone,
                "X-Pickle-Reported-Language": this.profile.language,
            },
        });
    }
    startSession(overrides = {}) {
        const body = {
            bgm_library: [],
            app_version: this.profile.appVersion,
            vocabulary: this.profile.vocabulary,
            rig_ready: true,
            client_connect_id: randomUUID(),
            room_demand: "none",
            platform: this.profile.platform,
            app_build: this.profile.appBuild,
            device_memory_bytes: 12262113280,
            establishment_aware: true,
            world_ready: false,
            ...overrides,
        };
        return this.request("POST", "/api/session", {
            body,
            headers: { "X-Client-Timezone": this.profile.timezone },
        });
    }
    sync() {
        return this.request("GET", "/api/sync");
    }
    getHistory(roomId) {
        return this.request("GET", `/api/rooms/${encodeURIComponent(roomId)}/history`);
    }
    getHistoryDelta(roomId, options) {
        return this.request("GET", `/api/rooms/${encodeURIComponent(roomId)}/history/delta`, {
            query: { after_seq: options.afterSeq, limit: options.limit ?? 500 },
        });
    }
    getHistoryPage(roomId, options) {
        return this.request("GET", `/api/rooms/${encodeURIComponent(roomId)}/history/page`, {
            query: { limit: options.limit ?? 250, before_seq: options.beforeSeq },
        });
    }
    async *history(roomId, options = {}) {
        let afterSeq = options.afterSeq ?? 0;
        for (;;) {
            const page = await this.getHistoryDelta(roomId, { afterSeq, limit: options.limit });
            yield page;
            if (!page.has_more || page.next_after <= afterSeq)
                return;
            afterSeq = page.next_after;
        }
    }
    async sendMessage(roomId, text, options = {}) {
        const clientMsgId = options.clientMsgId ?? randomUUID();
        const response = await this.request("POST", `/api/rooms/${encodeURIComponent(roomId)}/messages`, {
            body: {
                text,
                client_msg_id: clientMsgId,
                in_call: options.inCall ?? false,
                context: options.context,
                reply_to: options.replyTo ?? undefined,
            },
        });
        return { ...response, client_msg_id: clientMsgId };
    }
    markRead(roomId, seq) {
        return this.request("PUT", `/api/rooms/${encodeURIComponent(roomId)}/read`, {
            body: { seq, device_id: this.deviceId },
        });
    }
    getPhoneCall(callId) {
        return this.request("GET", `/api/phone-calls/${encodeURIComponent(callId)}`);
    }
    endPhoneCall(callId, options = {}) {
        return this.request("POST", "/api/actions", {
            body: {
                action_id: options.actionId ?? randomUUID(),
                in_call: options.inCall ?? false,
                payload: { call_id: callId },
                kind: "end_phone_call",
            },
        });
    }
    async *events(options = {}) {
        const response = await this.send("GET", "/api/events", {
            headers: { Accept: "text/event-stream" },
            signal: options.signal,
        });
        if (!response.body)
            return;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const parser = new SseParser();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done)
                    return;
                for (const frame of parser.push(value)) {
                    const delayMs = frame.retry;
                    if (delayMs !== undefined && Number.isSafeInteger(delayMs))
                        yield { event: "retry", delayMs };
                    const event = toPickleEvent(frame);
                    if (event)
                        yield event;
                }
            }
        }
        finally {
            await reader.cancel().catch(() => { });
        }
    }
    async getAttachmentThumbnail(path) {
        const encoded = path.split("/").map(encodeURIComponent).join("/");
        const response = await this.send("GET", `/api/attachments/${encoded}/thumbnail`, { auth: "token" });
        return {
            bytes: new Uint8Array(await response.arrayBuffer()),
            contentType: response.headers.get("content-type") ?? "",
        };
    }
    async getAttachment(path) {
        const response = await this.getAttachmentResponse(path);
        return {
            bytes: new Uint8Array(await response.arrayBuffer()),
            contentType: response.headers.get("content-type") ?? "",
        };
    }
    getAttachmentResponse(path, options = {}) {
        const encoded = path.split("/").map(encodeURIComponent).join("/");
        return this.send("GET", `/api/attachments/${encoded}`, { auth: "token", signal: options.signal });
    }
    getCharacter() {
        return this.request("GET", "/api/character");
    }
    getProfile(region = this.profile.deviceRegion) {
        return this.request("GET", "/api/profile", { query: { region } });
    }
    getSocialSnapshot(scopes = ALL_SOCIAL_SCOPES) {
        return this.request("GET", "/api/social/snapshot", { query: { scopes: scopes.join(",") } });
    }
    getScreen(kind, query) {
        return this.request("GET", `/api/screens/${encodeURIComponent(kind)}`, { query });
    }
    searchMessages(query) {
        return this.request("GET", "/api/screens/message-search", { query: { query } });
    }
    async getHandoff(name) {
        const screen = await this.request("GET", "/api/screens/handoff", { query: { name } });
        if (screen !== null && typeof screen === "object" && !Array.isArray(screen)) {
            if (screen.plan_blocks === undefined)
                screen.plan_blocks = [];
            if (screen.log_entries === undefined)
                screen.log_entries = [];
            if (screen.log_nodes === undefined)
                screen.log_nodes = [];
        }
        return screen;
    }
    getExploreSections() {
        return this.request("GET", "/api/screens/explore-sections");
    }
    reportOfferImpressions(offerIds) {
        return this.request("POST", "/api/offers/impressions", { body: { offer_ids: offerIds } });
    }
    reportPermissions(snapshots) {
        return this.request("PUT", "/api/device/permissions", {
            body: { device_id: this.deviceId, snapshots },
        });
    }
    requestLocationToken() {
        return this.request("POST", "/api/device/location/token", { body: { device_id: this.deviceId } });
    }
    getUiDefinitions() {
        return this.request("GET", "/api/ui-definitions", {
            auth: "none",
            headers: { "X-Pickle-Vocabulary": this.profile.vocabulary, "X-Client-Platform": this.profile.platform },
        });
    }
    getSecureAccount() {
        return this.request("GET", "/api/secure/account");
    }
    getEnclaveNodes(nonce = randomNonce()) {
        return this.request("GET", "/api/secure/nodes", { query: { nonce } });
    }
    getNodeStatus(node, nonce = randomNonce()) {
        return this.request("POST", `/api/secure/nodes/${encodeURIComponent(node)}/status`, { body: { nonce } });
    }
    getLogNodes() {
        return this.request("GET", "/api/secure/log/nodes");
    }
    getLogStoreListings(request) {
        return this.request("POST", "/api/secure/log/store/listings", { body: request });
    }
    getSharedLedger() {
        return this.request("GET", "/api/secure/ledger");
    }
    getTransfers() {
        return this.request("GET", "/api/secure/transfers");
    }
    async request(method, path, options = {}) {
        const response = await this.send(method, path, options);
        const text = await response.text();
        return (text === "" ? {} : JSON.parse(text));
    }
    async send(method, path, options = {}) {
        const headers = {
            Accept: "*/*",
            "Accept-Language": this.profile.acceptLanguage,
            "User-Agent": this.profile.userAgent,
            Pragma: "no-cache",
            "Cache-Control": "no-cache",
        };
        const auth = options.auth ?? "bearer";
        let usesClientBearer = auth === "bearer" || auth === "token";
        if (auth === "bearer" || auth === "app")
            Object.assign(headers, this.identityHeaders());
        if (options.body !== undefined)
            headers["Content-Type"] = "application/json";
        if (options.rawBody !== undefined && !headers["Content-Type"])
            headers["Content-Type"] = "application/octet-stream";
        for (const [name, value] of Object.entries(options.headers ?? {})) {
            const lower = name.toLowerCase();
            if (lower === "authorization")
                usesClientBearer = false;
            const existing = Object.keys(headers).find((key) => key.toLowerCase() === lower);
            if (existing !== undefined)
                delete headers[existing];
            headers[name] = value;
        }
        const query = queryString(options.query);
        const separator = query === "" ? "" : path.includes("?") ? "&" : "?";
        const url = this.baseUrl + path + separator + query;
        const body = options.rawBody !== undefined ? options.rawBody : options.body === undefined ? undefined : JSON.stringify(options.body);
        const { signal } = options;
        const execute = async (token) => {
            signal?.throwIfAborted();
            const response = await this.fetchImpl(url, {
                method,
                headers: token === undefined ? headers : { ...headers, Authorization: `Bearer ${token}` },
                body,
                signal,
            });
            if (!response.ok) {
                const text = await response.text();
                let errorBody = text;
                try {
                    errorBody = JSON.parse(text);
                }
                catch { }
                throw new PickleApiError(method, path, response.status, errorBody);
            }
            return response;
        };
        signal?.throwIfAborted();
        if (!usesClientBearer)
            return execute();
        const { accessToken, loginSession } = this.credentials;
        if (!loginSession) {
            if (accessToken === undefined)
                throw new Error("this client is signed out; give it credentials first");
            return execute(typeof accessToken === "function" ? await accessToken() : accessToken);
        }
        const access = await this.getSessionAccess(loginSession);
        try {
            return await execute(access.token);
        }
        catch (error) {
            if (!(error instanceof PickleApiError && error.status === 401 && error.detail === "token_expired"))
                throw error;
            if (this.sessionAccess === access)
                this.sessionAccess = undefined;
            signal?.throwIfAborted();
            return execute((await this.getSessionAccess(loginSession)).token);
        }
    }
    signInHeaders() {
        return {
            "X-Pickle-Onboarding-Flow": "4",
            "X-Pickle-Sign-In-Flow": "2",
            "X-Client-Timezone": this.profile.timezone,
            "X-Client-Platform": this.profile.platform,
        };
    }
    getSessionAccess(session) {
        if (this.sessionRotation)
            return this.sessionRotation;
        if (this.sessionAccess && !needsRefresh(this.sessionAccess.exp))
            return Promise.resolve(this.sessionAccess);
        this.sessionRotation = Promise.resolve()
            .then(() => this.rotateSession(session))
            .finally(() => { this.sessionRotation = undefined; });
        return this.sessionRotation;
    }
    async rotateSession(session) {
        this.sessionAccess = undefined;
        for (;;) {
            const retained = this.unsavedRotation;
            const refresh = retained ?? await this.refreshLoginSession(session.token);
            session.token = refresh.login_session_token;
            this.unsavedRotation = refresh;
            await session.onRotate(refresh);
            this.unsavedRotation = undefined;
            const token = refresh.login_session_jwt;
            const { exp } = decodeAccessToken(token);
            if (retained && needsRefresh(exp))
                continue;
            return (this.sessionAccess = { token, exp });
        }
    }
    identityHeaders() {
        const headers = {
            "X-Client-Version": this.profile.appVersion,
            "X-Client-Build": this.profile.appBuild,
            "X-Client-Launch-Id": this.launchId,
            "X-Pickle-Language": this.profile.language,
            "X-Pickle-Language-Source": this.profile.languageSource,
            "X-Pickle-Device-Region": this.profile.deviceRegion,
            "X-Pickle-Store-Country-Resolved": String(this.profile.storefrontCountry !== null),
        };
        if (this.profile.storefrontCountry !== null) {
            headers["X-Pickle-Storefront-Country"] = this.profile.storefrontCountry;
        }
        return headers;
    }
}
function queryString(query) {
    const pairs = query instanceof URLSearchParams ? [...query] : Object.entries(query ?? {});
    return pairs
        .filter((entry) => entry[1] !== undefined)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value).replace(/%2C/g, ",")}`)
        .join("&");
}
export function randomNonce() {
    const bytes = getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeAccessToken(token) {
    const payload = token.replace(/^Bearer\s+/i, "").split(".")[1];
    if (!payload)
        throw new Error("not a JWT");
    const bytes = Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (byte) => byte.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
}
