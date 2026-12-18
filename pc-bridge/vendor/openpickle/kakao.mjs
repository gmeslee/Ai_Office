// Adapted from openpickle (https://github.com/junhoyeo/openpickle, MIT License, see LICENSE).
import { getRandomValues, subtle } from "node:crypto";
export const KAKAO_NATIVE_APP_KEY = "41aae57a320049f89503212f8452b399";
export const KAKAO_REDIRECT_URI = `kakao${KAKAO_NATIVE_APP_KEY}://oauth`;
export const KAKAO_IOS_BUNDLE_ID = "com.pickle.client";
export const KAKAO_KA = "sdk/2.24.4 sdk_type/swift os/ios-18.1 lang/ko-KR res/1179x2556 device/iPhone origin/com.pickle.client appPkg/com.pickle.client";
export const DEFAULT_KAKAO_CONFIG = {
    clientId: KAKAO_NATIVE_APP_KEY, redirectUri: KAKAO_REDIRECT_URI,
    iosBundleId: KAKAO_IOS_BUNDLE_ID, ka: KAKAO_KA,
};
export class KakaoError extends Error {
    kind;
    constructor(kind, message) {
        super(message);
        this.name = "KakaoError";
        this.kind = kind;
    }
}
function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export async function pkceChallenge(verifier) {
    return base64url(new Uint8Array(await subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}
export async function kakaoAuthorize(config = DEFAULT_KAKAO_CONFIG) {
    const verifier = base64url(getRandomValues(new Uint8Array(32)));
    const url = new URL("https://kauth.kakao.com/oauth/authorize");
    url.search = new URLSearchParams({ response_type: "code", client_id: config.clientId,
        redirect_uri: config.redirectUri, code_challenge: await pkceChallenge(verifier),
        code_challenge_method: "S256", ka: config.ka }).toString();
    return { url: url.href, verifier, config, createdAt: Date.now() };
}
export function parseKakaoCode(input, redirectUri = KAKAO_REDIRECT_URI) {
    const value = input.trim();
    const invalid = () => new KakaoError("usage", "Expected a Kakao redirect URL or a nonempty authorization code");
    if (!value || /\s/.test(value))
        throw invalid();
    if (!value.includes(":")) {
        if (/[?&#/]/.test(value))
            throw invalid();
        return value;
    }
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw invalid();
    }
    if (`${url.protocol}//${url.host}${url.pathname}` !== redirectUri || url.username || url.password || url.hash)
        throw invalid();
    if (url.searchParams.has("error"))
        throw new KakaoError("auth", "Kakao authorization was denied; start Kakao login again");
    const codes = url.searchParams.getAll("code");
    if (codes.length !== 1 || !codes[0] || /\s/.test(codes[0]))
        throw invalid();
    return codes[0];
}
export async function exchangeKakaoCode(fetchImpl, code, verifier, config = DEFAULT_KAKAO_CONFIG) {
    try {
        const response = await fetchImpl("https://kauth.kakao.com/oauth/token", {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
            headers: { "Content-Type": "application/x-www-form-urlencoded", KA: config.ka },
            body: new URLSearchParams({ grant_type: "authorization_code", client_id: config.clientId,
                redirect_uri: config.redirectUri, code, code_verifier: verifier, ios_bundle_id: config.iosBundleId }).toString(),
        });
        if (!response.ok)
            throw new KakaoError([400, 401, 403].includes(response.status) ? "auth" : "api", `Kakao token exchange failed (${response.status})`);
        const body = await response.json().catch(() => null);
        if (typeof body?.id_token !== "string" || !body.id_token)
            throw new KakaoError("api", "Kakao response has no id_token");
        return body.id_token;
    }
    catch (error) {
        if (error instanceof KakaoError)
            throw error;
        if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))
            throw new KakaoError("timeout", "Kakao token exchange timed out");
        throw new KakaoError("network", "Kakao token endpoint could not be reached");
    }
}
