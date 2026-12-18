// Adapted from openpickle (https://github.com/junhoyeo/openpickle, MIT License, see LICENSE).
export class SseParser {
    buffer = "";
    event = "";
    data = [];
    id;
    retry;
    afterCarriageReturn = false;
    push(chunk) {
        if (this.afterCarriageReturn && chunk.startsWith("\n")) {
            chunk = chunk.slice(1);
            this.afterCarriageReturn = false;
        }
        if (chunk !== "")
            this.afterCarriageReturn = chunk.endsWith("\r");
        this.buffer += chunk;
        const frames = [];
        let newline;
        while ((newline = this.buffer.search(/\r\n|\r|\n/)) !== -1) {
            const line = this.buffer.slice(0, newline);
            const width = this.buffer.startsWith("\r\n", newline) ? 2 : 1;
            this.buffer = this.buffer.slice(newline + width);
            const frame = this.line(line);
            if (frame)
                frames.push(frame);
        }
        return frames;
    }
    line(line) {
        if (line === "")
            return this.dispatch();
        if (line.startsWith(":"))
            return;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" "))
            value = value.slice(1);
        if (field === "event")
            this.event = value;
        else if (field === "data")
            this.data.push(value);
        else if (field === "id")
            this.id = value;
        else if (field === "retry" && /^\d+$/.test(value))
            this.retry = Number(value);
    }
    dispatch() {
        const frame = { event: this.event || "message", data: this.data.join("\n") };
        if (this.id !== undefined)
            frame.id = this.id;
        if (this.retry !== undefined)
            frame.retry = this.retry;
        const empty = this.data.length === 0 && this.retry === undefined;
        this.event = "";
        this.data = [];
        this.retry = undefined;
        return empty ? undefined : frame;
    }
}
const isString = (value) => typeof value === "string";
const isBoolean = (value) => typeof value === "boolean";
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isV1 = (value) => isRecord(value) && value.v === 1;
const optional = (check) => (value) => value === undefined || check(value);
const nullable = (check) => (value) => value === null || check(value);
const arrayOf = (check) => (value) => Array.isArray(value) && value.every(check);
const recordOf = (check) => (value) => isRecord(value) && Object.values(value).every(check);
function object(checks) {
    const fields = Object.entries(checks);
    return (value) => isRecord(value) && fields.every(([key, check]) => check(value[key]));
}
function variants(checks) {
    const entries = Object.entries(checks);
    const byKind = new Map(entries.map(([kind, fields]) => [kind, object(fields)]));
    return (value) => isRecord(value) && isString(value.kind) && byKind.get(value.kind)?.(value) === true;
}
const chatMessage = { role: isString, id: isString, at: isNumber, channel: isString };
const roomSequence = { seq: isNumber, prev_seq: isNumber };
const isChat = variants({
    user: { ...chatMessage, ...roomSequence, text: isString, prev_seq: optional(isNumber) },
    assistant: { ...chatMessage, ...roomSequence, text: isString, parts: arrayOf(isNumber) },
    assistant_partial: { ...chatMessage, text: isString, parts: arrayOf(isNumber) },
    subagent: { ...chatMessage, ...roomSequence, title: isString, path: isString },
    pending: { on: isBoolean },
    responder: { state: isString },
    activity: { state: isString, label: optional(isString), typing: optional(isBoolean) },
    reaction: {
        ...roomSequence,
        id: isString,
        target_id: isString,
        part: isNumber,
        actor: isString,
        emoji: isString,
        at: isNumber,
    },
});
const creditFields = {
    allowance: isNumber,
    used: isNumber,
    remaining: isNumber,
    bonus: isNumber,
    exhausted: isBoolean,
    reset_at: isString,
    ticket_credits: isNumber,
    tickets: isNumber,
    tickets_by_kind: recordOf(isNumber),
    ticket_auto_use: isBoolean,
    period: isString,
    balance: isNumber,
    credit_auto_use: isBoolean,
    auto_use_order: isString,
    ticket_order: isString,
    credit_spending: isBoolean,
};
const isLevelMilestone = object({ level: isNumber, amount: isNumber, full_size: isBoolean });
const levelRewardFields = {
    level_milestones: arrayOf(isLevelMilestone),
    next_level_reward_level: isNumber,
    next_level_reward_amount: isNumber,
};
const isUsage = variants({
    energy: { pct: isNumber, state: isString },
    credits: creditFields,
    jelly: {
        count: isNumber,
        rewards: object({
            ...levelRewardFields,
            day: isString,
            checkin_available: isBoolean,
            checkin_amount: isNumber,
            talk_seconds: isNumber,
            talk_milestones: Array.isArray,
            talk_claimable: isNumber,
            friends_reward_day: isString,
            notices: Array.isArray,
            purchase_granted: isBoolean,
        }),
        batch: object({ accepted: isNumber, eating: isBoolean, rev: isNumber }),
    },
    plan: { plan: isString, plan_rank: isNumber, expires_at: nullable(isString), credits: object(creditFields) },
});
const isStatus = object({
    ...levelRewardFields,
    color_combo_id: isString,
    level: isNumber,
    xp: isNumber,
    xp_next: isNumber,
    satiety: isNumber,
    portrait_redraw_due: isBoolean,
    body_color: isString,
    line_id: isString,
    body_hex: isString,
    line_hex: isString,
    energy_pct: isNumber,
    energy_exhausted: isBoolean,
    jelly_count: isNumber,
    jelly_checkin_available: isBoolean,
    jelly_checkin_amount: isNumber,
    jelly_notice_kind: isString,
    jelly_notice_amount: isNumber,
});
const isWidget = variants({
    bgm_catalog: {
        widget: isString,
        tracks: arrayOf(object({
            name: isString,
            title: isString,
            emoji: isString,
            sha256: isString,
            bytes: isNumber,
            group: optional(isString),
        })),
    },
    state: { widget: isString, revision: isNumber, data: isRecord },
});
const isSync = object({ rev: isNumber });
const isRoom = variants({
    advanced: {
        room_id: isString,
        last_seq: isNumber,
        room: object({
            room_id: isString,
            kind: isString,
            title: isString,
            peer: nullable(object({
                user_id: isString,
                handle: isString,
                display_name: isString,
                avatar_url: isString,
                character_avatar_url: isString,
                character_name: isString,
            })),
            member_count: isNumber,
            last_seq: isNumber,
            read_seq: isNumber,
            role: isString,
            last_event_at: isString,
            observer: isBoolean,
            unread: isNumber,
            muted: isBoolean,
            pinned_at: nullable(isString),
            peer_read_seq: nullable(isNumber),
            peer_read_at: nullable(isString),
            peer_joined_at: nullable(isString),
            request_id: isString,
            request_role: isString,
            extra_conversation_unread: isBoolean,
        }),
    },
});
export function toPickleEvent({ event: name, data: raw }) {
    if (raw === "")
        return undefined;
    let data;
    try {
        data = JSON.parse(raw);
    }
    catch {
        return { event: "unknown", name, data: raw };
    }
    if (isV1(data)) {
        switch (name) {
            case "chat":
                if (isChat(data))
                    return { event: name, data };
                break;
            case "usage":
                if (isUsage(data))
                    return { event: name, data };
                break;
            case "status":
                if (isStatus(data))
                    return { event: name, data };
                break;
            case "widget":
                if (isWidget(data))
                    return { event: name, data };
                break;
            case "sync":
                if (isSync(data))
                    return { event: name, data };
                break;
            case "room":
                if (isRoom(data))
                    return { event: name, data };
                break;
        }
    }
    return { event: "unknown", name, data };
}
