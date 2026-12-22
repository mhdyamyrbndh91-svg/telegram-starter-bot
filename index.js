// ربات ارسال زمان‌دار بنر - بدون هیچ کتابخانه (Node.js 22 به بالا)
const fs = process.getBuiltinModule("fs");

const TOKEN = process.env.TELEGRAM_BOT_TOKEN; // از تنظیمات پنل خوانده می‌شود
const CODE = "238971"; // رمز مدیر شدن
const DB = fs.existsSync("/data") ? "/data/banner.json" : "banner.json";

const state = {
  admin: 0, banner: null, buttons: [], groups: {},
  interval: 30, active: false, nextRun: 0, deletePrev: true,
};
let waiting = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const save = () => {
  fs.writeFileSync(DB + ".tmp", JSON.stringify(state));
  fs.renameSync(DB + ".tmp", DB);
};

async function api(method, params = {}, timeout = 20) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeout * 1000),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, description: String(e.message) };
  }
}

const say = (text, keyboard) =>
  api("sendMessage", {
    chat_id: state.admin, text,
    ...(keyboard && { reply_markup: { inline_keyboard: keyboard } }),
  });

const btn = (text, data) => ({ text, callback_data: data });

function panel() {
  return say(
    `پنل مدیریت\n\nوضعیت: ${state.active ? "🟢 روشن" : "🔴 خاموش"}\n` +
    `بنر: ${state.banner ? "ثبت شده ✅" : "ندارد ❌"}\n` +
    `تعداد دکمه‌ها: ${state.buttons.flat().length}\n` +
    `تعداد گروه‌ها: ${Object.keys(state.groups).length}\n` +
    `فاصله ارسال: هر ${state.interval} دقیقه`,
    [
      [btn("🖼 ثبت بنر", "banner"), btn("🔘 دکمه شیشه‌ای", "buttons")],
      [btn("۱۰ دقیقه", "i10"), btn("۳۰ دقیقه", "i30"), btn("۱ ساعت", "i60")],
      [btn("⏱ زمان دلخواه", "interval"), btn("👁 پیش‌نمایش", "preview")],
      [btn(state.active ? "⏹ توقف" : "▶️ شروع", "toggle"), btn("🚀 ارسال فوری", "now")],
      [btn(`🗑 حذف بنر قبلی: ${state.deletePrev ? "بله" : "خیر"}`, "del")],
      [btn("👥 لیست گروه‌ها", "groups")],
    ]);
}

function sendBanner(chatId) {
  const b = state.banner;
  const params = { chat_id: chatId };
  if (state.buttons.length) params.reply_markup = { inline_keyboard: state.buttons };
  if (b.type === "text")
    return api("sendMessage", { ...params, text: b.text, entities: b.entities });
  const method = "send" + b.type[0].toUpperCase() + b.type.slice(1);
  return api(method, { ...params, [b.type]: b.fileId, caption: b.text, caption_entities: b.entities });
}

async function broadcast() {
  let ok = 0, fail = 0;
  for (let [id, group] of Object.entries(state.groups)) {
    let res = await sendBanner(id);
    const info = res.parameters || {};
    if (res.error_code === 429) {
      await sleep(((info.retry_after || 5) + 1) * 1000);
      res = await sendBanner(id);
    } else if (info.migrate_to_chat_id) {
      delete state.groups[id];
      id = String(info.migrate_to_chat_id);
      group.last = null;
      state.groups[id] = group;
      res = await sendBanner(id);
    }
    if (res.ok) {
      ok++;
      if (state.deletePrev && group.last)
        await api("deleteMessage", { chat_id: id, message_id: group.last });
      group.last = res.result.message_id;
    } else {
      fail++;
      console.log("send error", id, res.description);
      if (res.error_code === 403 || String(res.description).includes("chat not found"))
        delete state.groups[id];
    }
    await sleep(100);
  }
  save();
  return { ok, fail };
}

function parseButtons(text) {
  const rows = [];
  for (const line of text.trim().split("\n")) {
    const row = [];
    for (const part of line.split("|")) {
      const i = part.lastIndexOf(" - ");
      if (i < 0) return null;
      let url = part.slice(i + 3).trim();
      if (url.startsWith("@")) url = "https://t.me/" + url.slice(1);
      else if (url.startsWith("t.me/")) url = "https://" + url;
      if (!/^(https?|tg):\/\//.test(url)) return null;
      row.push({ text: part.slice(0, i).trim(), url });
    }
    rows.push(row);
  }
  return rows;
}

function extractBanner(m) {
  for (const type of ["photo", "video", "animation"]) {
    if (!m[type]) continue;
    const media = type === "photo" ? m.photo.at(-1) : m[type];
    return { type, fileId: media.file_id, text: m.caption || "", entities: m.caption_entities || [] };
  }
  return m.text ? { type: "text", text: m.text, entities: m.entities || [] } : null;
}

async function preview() {
  if (!state.banner) return say("اول بنر را ثبت کن.");
  const res = await sendBanner(state.admin);
  if (!res.ok) await say("خطا: " + res.description);
}

function addGroup(chat) {
  state.groups[chat.id] ||= { title: chat.title, last: null };
  save();
}

function setInterval_(minutes) {
  state.interval = minutes;
  state.nextRun = Date.now() + minutes * 60000;
  save();
}

async function onMessage(m) {
  const text = m.text || "";
  const user = m.from?.id;
  if (["group", "supergroup"].includes(m.chat.type)) {
    if (user === state.admin && text.split("@")[0] === "/add") {
      addGroup(m.chat);
      await say(`✅ گروه ثبت شد: ${m.chat.title}`);
    }
    return;
  }
  if (m.chat.type !== "private") return;
  if (!state.admin && text === `/start ${CODE}`) {
    state.admin = user;
    save();
    return panel();
  }
  if (user !== state.admin) return;
  if (["/start", "/panel", "/cancel"].includes(text)) {
    waiting = null;
  } else if (waiting === "banner") {
    const banner = extractBanner(m);
    if (!banner) return say("فقط متن، عکس، ویدیو یا گیف بفرست. /cancel");
    state.banner = banner;
    waiting = null;
    save();
    await preview();
  } else if (waiting === "buttons") {
    const rows = text.trim() === "حذف" ? [] : parseButtons(text);
    if (!rows) return say("فرمت اشتباه است. مثال:\nکانال ما - https://t.me/example\n/cancel");
    state.buttons = rows;
    waiting = null;
    save();
    await preview();
  } else if (waiting === "interval") {
    // ارقام فارسی و عربی هم قبول می‌شود
    const n = Number(text.replace(/[۰-۹٠-٩]/g, (d) => d.charCodeAt(0) & 15));
    if (!Number.isInteger(n) || n < 1) return say("یک عدد (دقیقه) بفرست. /cancel");
    setInterval_(n);
    waiting = null;
  }
  await panel();
}

async function onCallback(q) {
  await api("answerCallbackQuery", { callback_query_id: q.id });
  if (q.from.id !== state.admin) return;
  const data = q.data;
  waiting = null;
  if (["banner", "buttons", "interval"].includes(data)) {
    waiting = data;
    return say({
      banner: "بنر را بفرست (متن، عکس، ویدیو یا گیف همراه کپشن).",
      buttons: "هر خط یک ردیف دکمه است:\nمتن دکمه - لینک\nبرای دو دکمه کنار هم:\n" +
        "کانال - @example | سایت - https://example.com\n\nبرای حذف دکمه‌ها بنویس: حذف",
      interval: "هر چند دقیقه ارسال شود؟ (مثلا 45)",
    }[data]);
  }
  if (["i10", "i30", "i60"].includes(data)) setInterval_(Number(data.slice(1)));
  else if (data === "preview") return preview();
  else if (data === "toggle") {
    if (!state.active && !state.banner) return say("اول بنر را ثبت کن.");
    state.active = !state.active;
    state.nextRun = 0;
  } else if (data === "now") {
    if (!state.banner) return say("اول بنر را ثبت کن.");
    const { ok, fail } = await broadcast();
    state.nextRun = Date.now() + state.interval * 60000;
    await say(`ارسال شد ✅ موفق: ${ok} | ناموفق: ${fail}`);
  } else if (data === "del") state.deletePrev = !state.deletePrev;
  else if (data === "groups") {
    const names = Object.values(state.groups).map((g) => "• " + g.title).join("\n");
    return say(names.slice(0, 4000) || "هنوز گروهی ثبت نشده.");
  }
  save();
  await panel();
}

function onMember({ chat, new_chat_member }) {
  if (!["group", "supergroup"].includes(chat.type)) return;
  if (["left", "kicked"].includes(new_chat_member.status)) {
    delete state.groups[chat.id];
    save();
  } else addGroup(chat);
}

async function main() {
  if (fs.existsSync(DB)) Object.assign(state, JSON.parse(fs.readFileSync(DB, "utf8")));
  console.log("[bot] banner bot started");
  let offset = 0;
  for (;;) {
    let wait = 50;
    if (state.active && state.banner) {
      if (Date.now() >= state.nextRun) {
        state.nextRun = Date.now() + state.interval * 60000;
        await broadcast();
      }
      wait = Math.max(0, Math.min(50, Math.floor((state.nextRun - Date.now()) / 1000)));
    }
    const res = await api("getUpdates", {
      offset, timeout: wait,
      allowed_updates: ["message", "callback_query", "my_chat_member"],
    }, wait + 10);
    if (!res.ok) {
      console.log("poll error", res.description);
      await sleep(5000);
      continue;
    }
    for (const u of res.result) {
      offset = u.update_id + 1;
      try {
        if (u.message) await onMessage(u.message);
        else if (u.callback_query) await onCallback(u.callback_query);
        else if (u.my_chat_member) onMember(u.my_chat_member);
      } catch (e) {
        console.log("update error", e.message);
      }
    }
  }
}

main();
