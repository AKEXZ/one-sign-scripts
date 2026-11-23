/**
 * 账号密码登录（邮箱），每日签到 + 领红包 + 可选抽奖
 * 变量：ONESIGN_ANDNODE_EMAIL（登录邮箱或ID，多账号换行分隔）
 *       ONESIGN_ANDNODE_PASSWORD（登录密码，多账号换行分隔，与邮箱按顺序一一对应；只填一行时所有账号共用）
 *       ONESIGN_ANDNODE_REDPACKET（可选，每日领红包次数，默认 3，填 0 关闭）
 *       ONESIGN_ANDNODE_LOTTERY（可选，抽奖次数，每次消耗 1 积分，默认 0 关闭）
 *       ONESIGN_ANDNODE_COOKIE（可选备用：不填账号密码时，可用浏览器 Cookie 整段登录）
 *
 * cron: 10 9 * * *
 * new Env('AndNode签到');
 */

const axios = require("axios");
const crypto = require("crypto");

const SCRIPT_NAME = "AndNode";
const BASE = "https://cloud.andnode.com";
const URL_LOGIN = BASE + "/login";
const URL_LOGIN_EMAIL = BASE + "/login?action=email";
const URL_INDEX = BASE + "/addons?_plugin=8&_controller=index&_action=index";
const URL_SIGN = BASE + "/addons?_plugin=8&_controller=index&_action=sign";
const URL_REDPACKET_PAGE = BASE + "/addons?_plugin=8&_controller=redpacket&_action=index";
const URL_REDPACKET_CLAIM = BASE + "/addons?_plugin=8&_controller=redpacket&_action=claim";
const URL_LOTTERY_DRAW = BASE + "/addons?_plugin=8&_controller=lottery&_action=draw";
const UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// 站点前端密码加密：AES-128-CBC / PKCS7，输出 Base64
const AES_KEY = "idcsmart.finance";
const AES_IV = "9311019310287172";

const { getConfig } = (() => {
    const fs = require("fs");
    const path = require("path");
    function getConfig(key, envName) {
        if (process.env[envName]) return process.env[envName];
        try {
            const configPath = path.join(__dirname, "..", "config.yml");
            if (fs.existsSync(configPath)) {
                const yaml = require("js-yaml");
                const config = yaml.load(fs.readFileSync(configPath, "utf8"));
                const keys = key.split(".");
                let val = config;
                for (const k of keys) {
                    if (val && typeof val === "object") val = val[k];
                    else return undefined;
                }
                return val;
            }
        } catch (e) {}
        return undefined;
    }
    return { getConfig };
})();

function getNumber(key, envName, def) {
    const raw = getConfig(key, envName);
    if (raw === undefined || raw === null || raw === "") return def;
    const n = parseInt(String(raw).trim(), 10);
    return Number.isNaN(n) ? def : n;
}

// 多账号按行拆分（邮箱含 @，因此不使用 @ 作分隔符）
function splitLines(raw) {
    return String(raw || "")
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
}

// Cookie 兼容：历史上用 @ 或换行分隔
function splitCookies(raw) {
    return String(raw || "")
        .split(/[@\n]/)
        .map(s => s.trim())
        .filter(Boolean);
}

function maskAccount(email) {
    const s = String(email || "");
    const at = s.indexOf("@");
    if (at > 1) return s.slice(0, 2) + "***" + s.slice(at);
    if (s.length <= 2) return s ? s[0] + "***" : "***";
    return s.slice(0, 2) + "***";
}

function encryptPassword(password) {
    const key = Buffer.from(AES_KEY, "utf8");
    const iv = Buffer.from(AES_IV, "utf8");
    const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
    return Buffer.concat([cipher.update(String(password), "utf8"), cipher.final()]).toString("base64");
}

// 极简 Cookie 容器，替代 axios-cookiejar-support，避免额外依赖
class CookieJar {
    constructor() {
        this.cookies = new Map();
    }

    apply(headers) {
        if (!headers) return;
        const raw = headers["set-cookie"] || headers["Set-Cookie"];
        if (!raw) return;
        const list = Array.isArray(raw) ? raw : [raw];
        for (const line of list) {
            if (typeof line !== "string") continue;
            const first = line.split(";")[0];
            const idx = first.indexOf("=");
            if (idx <= 0) continue;
            const name = first.slice(0, idx).trim();
            const value = first.slice(idx + 1).trim();
            if (!name) continue;
            if (!value || /Max-Age=0\b/i.test(line) || /expires=Thu, 01 Jan 1970/i.test(line)) {
                this.cookies.delete(name);
            } else {
                this.cookies.set(name, value);
            }
        }
    }

    del(name) {
        this.cookies.delete(name);
    }

    header() {
        return Array.from(this.cookies.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join("; ");
    }
}

function headers(cookie, extra) {
    return Object.assign(
        {
            "User-Agent": UA,
            "Accept-Language": "zh-CN,zh;q=0.9",
            Referer: URL_INDEX,
            "X-Requested-With": "XMLHttpRequest",
            Cookie: cookie
        },
        extra || {}
    );
}

async function httpRequest(options) {
    try {
        const response = await axios(options);
        return { status: response.status, data: response.data, headers: response.headers };
    } catch (e) {
        if (e.response) {
            return { status: e.response.status, data: e.response.data, headers: e.response.headers };
        }
        return { status: 0, data: null, headers: null, error: e.message };
    }
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

// 站点接口统一返回 { status: 200, msg: "", data: {} }，axios 一般已解析成对象
function parseJson(data) {
    if (!data) return null;
    if (typeof data === "object") return data;
    try {
        return JSON.parse(String(data));
    } catch (e) {
        return null;
    }
}

// 登录失败时站点会把错误文案以注释形式回显（alert-body）
function extractLoginError(html) {
    const m = html.match(/alert-body"[^>]*>\s*([^<]{1,80}?)\s*</);
    if (m && m[1]) return m[1].trim();
    return "";
}

// 账号密码登录，返回可用 Cookie
async function loginByEmail(email, password) {
    const jar = new CookieJar();

    const page = await httpRequest({
        method: "GET",
        url: URL_LOGIN,
        headers: {
            "User-Agent": UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Cache-Control": "no-cache"
        },
        timeout: 20000,
        maxRedirects: 5,
        responseType: "text",
        transformResponse: [d => d],
        validateStatus: () => true
    });

    if (page.status !== 200 || typeof page.data !== "string") {
        return { ok: false, reason: `登录页获取失败（${page.status}${page.error ? "，" + page.error : ""}）` };
    }
    jar.apply(page.headers);

    const tokenMatch = page.data.match(/name="token"[^>]*value="([^"]+)"/);
    if (!tokenMatch) {
        return { ok: false, reason: "登录页未找到 token 字段，站点可能已改版" };
    }

    const form = new URLSearchParams();
    form.append("token", tokenMatch[1]);
    form.append("email", String(email));
    form.append("password", encryptPassword(password));

    const res = await httpRequest({
        method: "POST",
        url: URL_LOGIN_EMAIL,
        headers: {
            "User-Agent": UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Content-Type": "application/x-www-form-urlencoded",
            Origin: BASE,
            Referer: URL_LOGIN,
            Cookie: jar.header()
        },
        data: form.toString(),
        timeout: 20000,
        maxRedirects: 0,
        responseType: "text",
        transformResponse: [d => d],
        validateStatus: () => true
    });

    jar.apply(res.headers);
    if (res.status === 0) {
        return { ok: false, reason: `登录请求失败（${res.error || "网络异常"}）` };
    }

    const html = typeof res.data === "string" ? res.data : "";
    const location = String((res.headers && res.headers.location) || "");
    const stillLoginPage = html.indexOf('action="/login?action=email"') !== -1;

    if (stillLoginPage) {
        const err = extractLoginError(html);
        return { ok: false, reason: err || "登录失败（站点返回登录页）" };
    }
    if (res.status >= 300 && res.status < 400 && /login/i.test(location) && !/action=/i.test(location)) {
        return { ok: false, reason: "登录失败（被重定向回登录页）" };
    }

    jar.del("login_error_log");
    const cookie = jar.header();
    if (!cookie) {
        return { ok: false, reason: "登录后未取得 Cookie" };
    }
    return { ok: true, cookie };
}

// 通过「我的积分」页面判断登录态是否有效
async function checkLogin(cookie) {
    const res = await httpRequest({
        method: "GET",
        url: URL_INDEX,
        headers: headers(cookie, {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "X-Requested-With": undefined
        }),
        timeout: 20000,
        maxRedirects: 5,
        responseType: "text",
        transformResponse: [d => d]
    });
    if (res.status !== 200 || typeof res.data !== "string") {
        return { ok: false, reason: `我的积分页面返回异常（${res.status}${res.error ? "，" + res.error : ""}）` };
    }
    if (res.data.indexOf("我的积分") === -1) {
        return { ok: false, reason: "未识别到「我的积分」页面，登录态可能已失效" };
    }
    return { ok: true };
}

async function doSign(cookie) {
    const res = await httpRequest({
        method: "POST",
        url: URL_SIGN,
        headers: headers(cookie, { "Content-Type": "application/x-www-form-urlencoded" }),
        timeout: 20000,
        responseType: "text",
        transformResponse: [d => d]
    });
    return { status: res.status, body: parseJson(res.data), raw: res.data };
}

async function doClaim(cookie) {
    const res = await httpRequest({
        method: "POST",
        url: URL_REDPACKET_CLAIM,
        headers: headers(cookie, {
            "Content-Type": "application/x-www-form-urlencoded",
            Referer: URL_REDPACKET_PAGE
        }),
        timeout: 20000,
        responseType: "text",
        transformResponse: [d => d]
    });
    return { status: res.status, body: parseJson(res.data), raw: res.data };
}

async function doDraw(cookie) {
    const res = await httpRequest({
        method: "POST",
        url: URL_LOTTERY_DRAW,
        headers: headers(cookie, { "Content-Type": "application/x-www-form-urlencoded" }),
        timeout: 20000,
        responseType: "text",
        transformResponse: [d => d]
    });
    return { status: res.status, body: parseJson(res.data), raw: res.data };
}

async function runAccount(cookie, tag, opts) {
    let success = true;

    const login = await checkLogin(cookie);
    if (!login.ok) {
        console.log(`${tag}登录状态异常：${login.reason}`);
        return false;
    }

    // 每日签到
    const sign = await doSign(cookie);
    const signBody = sign.body;
    if (signBody && signBody.status === 200 && signBody.data) {
        const d = signBody.data;
        console.log(
            `${tag}签到成功：+${d.points} 积分，连续 ${d.continuous_days} 天，` +
                `累计 ${d.total} 积分（${d.level_name}，距 ${d.level_next} 还差 ${d.level_need} 分）`
        );
    } else {
        const msg = (signBody && signBody.msg) || (typeof sign.raw === "string" ? sign.raw.slice(0, 120) : "");
        if (/已签到|已经签到|重复签到/.test(msg)) {
            console.log(`${tag}今日已签到（${msg}）`);
        } else {
            console.log(`${tag}签到失败：${msg || "未知原因"}`);
            success = false;
        }
    }
    await sleep(1500);

    // 日常红包
    if (opts.redpacket > 0) {
        await httpRequest({
            method: "GET",
            url: URL_REDPACKET_PAGE,
            headers: headers(cookie, {
                Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "X-Requested-With": undefined
            }),
            timeout: 20000,
            maxRedirects: 5,
            responseType: "text",
            transformResponse: [d => d]
        });
        await sleep(1000);

        let got = 0;
        for (let i = 0; i < opts.redpacket; i++) {
            const r = await doClaim(cookie);
            const body = r.body;
            if (!body || body.status !== 200 || !body.data) {
                const msg = (body && body.msg) || (typeof r.raw === "string" ? r.raw.slice(0, 120) : "");
                if (/抢完|领完|上限|次数/.test(msg)) {
                    console.log(`${tag}红包结束：${msg}`);
                } else {
                    console.log(`${tag}领红包失败：${msg || "未知原因"}`);
                    success = false;
                }
                break;
            }
            const d = body.data;
            if (d.state === "win") {
                got++;
                if (Number(d.amount) > 0) {
                    console.log(`${tag}领红包成功：+${d.amount} 元余额（今日第 ${d.today} 个）`);
                } else {
                    console.log(`${tag}领红包成功：+${d.points || 0} 积分（今日第 ${d.today} 个）`);
                }
            } else {
                console.log(`${tag}未领到红包：${d.state || ""}，今日已领 ${d.today || 0} 个`);
                break;
            }
            await sleep(1200 + Math.floor(Math.random() * 800));
        }
        if (got === 0 && opts.redpacket > 0) {
            console.log(`${tag}本次未领到红包`);
        }
    }

    // 幸运抽奖（消耗积分，默认关闭）
    if (opts.lottery > 0) {
        for (let i = 0; i < opts.lottery; i++) {
            const r = await doDraw(cookie);
            const body = r.body;
            if (!body || body.status !== 200 || !body.data) {
                const msg = (body && body.msg) || (typeof r.raw === "string" ? r.raw.slice(0, 120) : "");
                console.log(`${tag}抽奖结束：${msg || "未知原因"}`);
                if (/积分不足/.test(msg)) break;
                success = false;
                break;
            }
            const d = body.data;
            const value = Number(d.value) > 0 ? `（+${d.value}${d.type === "balance" ? " 元" : " 积分"}）` : "";
            console.log(`${tag}第 ${i + 1} 次抽奖：${d.name || "未中奖"}${value}`);
            await sleep(1200);
        }
    }

    return success;
}

async function andnode() {
    let success = true;
    console.log(`【${SCRIPT_NAME}】：开始签到...`);

    const emails = splitLines(getConfig("andnode.email", "ONESIGN_ANDNODE_EMAIL"));
    const passwords = splitLines(getConfig("andnode.password", "ONESIGN_ANDNODE_PASSWORD"));
    const cookies = splitCookies(getConfig("andnode.cookie", "ONESIGN_ANDNODE_COOKIE"));

    const accounts = [];
    if (emails.length) {
        if (!passwords.length) {
            console.log(`【${SCRIPT_NAME}】：已配置 ONESIGN_ANDNODE_EMAIL，但缺少 ONESIGN_ANDNODE_PASSWORD`);
            process.exit(1);
        }
        for (let i = 0; i < emails.length; i++) {
            const pwd = passwords.length === 1 ? passwords[0] : passwords[i];
            accounts.push({ email: emails[i], password: pwd || "", cookie: "" });
        }
    } else if (cookies.length) {
        for (const c of cookies) accounts.push({ email: "", password: "", cookie: c });
    } else {
        console.log(`【${SCRIPT_NAME}】：未配置 ONESIGN_ANDNODE_EMAIL / ONESIGN_ANDNODE_PASSWORD 变量`);
        process.exit(1);
    }

    const opts = {
        redpacket: getNumber("andnode.redpacket", "ONESIGN_ANDNODE_REDPACKET", 3),
        lottery: getNumber("andnode.lottery", "ONESIGN_ANDNODE_LOTTERY", 0)
    };
    if (opts.redpacket < 0) opts.redpacket = 0;
    if (opts.lottery < 0) opts.lottery = 0;

    const mode = emails.length ? "账号密码登录" : "Cookie 登录";
    console.log(
        `【${SCRIPT_NAME}】：共 ${accounts.length} 个账号（${mode}），红包 ${opts.redpacket} 次，抽奖 ${opts.lottery} 次`
    );

    for (let i = 0; i < accounts.length; i++) {
        const acc = accounts[i];
        let tag = accounts.length > 1 ? `【账号 ${i + 1}/${accounts.length}】` : "";
        if (acc.email) tag = accounts.length > 1 ? `【账号 ${i + 1}/${accounts.length} ${maskAccount(acc.email)}】` : `【${maskAccount(acc.email)}】`;

        try {
            let cookie = acc.cookie;
            if (acc.email) {
                if (!acc.password) {
                    console.log(`${tag}缺少密码，跳过`);
                    success = false;
                    continue;
                }
                const lr = await loginByEmail(acc.email, acc.password);
                if (!lr.ok) {
                    console.log(`${tag}登录失败：${lr.reason}`);
                    success = false;
                    continue;
                }
                cookie = lr.cookie;
            }
            const ok = await runAccount(cookie, tag, opts);
            if (!ok) success = false;
        } catch (e) {
            console.log(`${tag}执行异常：${e.message}`);
            success = false;
        }
        if (i < accounts.length - 1) {
            await sleep(3000 + Math.floor(Math.random() * 2000));
        }
    }

    console.log(`【${SCRIPT_NAME}】：签到流程结束${success ? "" : "（存在失败项）"}`);
    if (!success) process.exit(1);
}

andnode();
