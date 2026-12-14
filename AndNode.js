/**
 * 账号密码登录（邮箱），每日签到 + 领红包 + 可选抽奖
 * 变量：ONESIGN_ANDNODE_EMAIL（登录邮箱或ID，多账号换行分隔）
 *       ONESIGN_ANDNODE_PASSWORD（登录密码，多账号换行分隔，与邮箱按顺序一一对应；只填一行时所有账号共用）
 *       ONESIGN_ANDNODE_REDPACKET（可选，每日领红包次数，默认 3，填 0 关闭）
 *       ONESIGN_ANDNODE_LOTTERY（可选，抽奖次数，每次消耗 1 积分，默认 0 关闭）
 *       ONESIGN_ANDNODE_COOKIE（可选备用：不填账号密码时，可用浏览器 Cookie 整段登录）
 *
 * 登录态缓存：账号密码登录成功后将 Cookie 写入脚本同目录 .andnode_cookie.json，
 * 后续运行优先复用；仅当校验发现 Cookie 已失效时才重新登录，避免每次都登录。
 *
 * cron: 10 9 * * *
 * new Env('AndNode签到');
 */

const axios = require("axios");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { notify_result } = require("./notify.js");

const SCRIPT_NAME = "AndNode";
const BASE = "https://cloud.andnode.com";
const URL_LOGIN = BASE + "/login";
const URL_LOGIN_EMAIL = BASE + "/login?action=email";
const URL_INDEX = BASE + "/addons?_plugin=8&_controller=index&_action=index";
const URL_SIGN = BASE + "/addons?_plugin=8&_controller=index&_action=sign";
const URL_REDPACKET_PAGE = BASE + "/addons?_plugin=8&_controller=redpacket&_action=index";
const URL_REDPACKET_CLAIM = BASE + "/addons?_plugin=8&_controller=redpacket&_action=claim";
const URL_LOTTERY_PAGE = BASE + "/addons?_plugin=8&_controller=lottery&_action=index";
const URL_LOTTERY_DRAW = BASE + "/addons?_plugin=8&_controller=lottery&_action=draw";
const UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ACCEPT_HTML = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

// 站点前端密码加密：AES-128-CBC / PKCS7，输出 Base64
const AES_KEY = "idcsmart.finance";
const AES_IV = "9311019310287172";

// 站点写操作需先取页面票据（data-mk-ticket），且服务端校验停留时间，模拟人工点击间隔
const INTERACTION_DELAY_MIN = 2000;
const INTERACTION_DELAY_MAX = 3500;

// Cookie 登录态缓存文件（与脚本同目录，权限 600）
const CACHE_FILE = path.join(__dirname, ".andnode_cookie.json");

const { getConfig } = (() => {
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

function readCookieCache() {
    try {
        if (!fs.existsSync(CACHE_FILE)) return {};
        const raw = fs.readFileSync(CACHE_FILE, "utf8");
        const obj = JSON.parse(raw);
        return obj && typeof obj === "object" ? obj : {};
    } catch (e) {
        console.log(`【${SCRIPT_NAME}】：Cookie 缓存读取失败（${e.message}），本次将重新登录`);
        return {};
    }
}

function saveCookieCache(cache) {
    try {
        fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), { mode: 0o600 });
        try {
            fs.chmodSync(CACHE_FILE, 0o600);
        } catch (e) {}
    } catch (e) {
        console.log(`【${SCRIPT_NAME}】：Cookie 缓存写入失败（${e.message}），本次仅在内存中使用`);
    }
}

function storeCookie(cache, email, jar) {
    if (!email) return;
    const cookie = jar.header();
    if (!cookie) return;
    cache[email] = { cookie: cookie, saved_at: Date.now() };
    saveCookieCache(cache);
}

function dropCookie(cache, email) {
    if (!email || !cache[email]) return;
    delete cache[email];
    saveCookieCache(cache);
}

function formatAge(ts) {
    if (!ts) return "未知时间";
    const diff = Date.now() - Number(ts);
    if (!Number.isFinite(diff) || diff < 0) return "未知时间";
    const min = Math.floor(diff / 60000);
    if (min < 60) return `${Math.max(min, 0)} 分钟前`;
    const hour = Math.floor(min / 60);
    if (hour < 24) return `${hour} 小时前`;
    return `${Math.floor(hour / 24)} 天前`;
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

    static fromHeader(text) {
        const jar = new CookieJar();
        String(text || "")
            .split(";")
            .forEach(part => {
                const idx = part.indexOf("=");
                if (idx <= 0) return;
                const name = part.slice(0, idx).trim();
                const value = part.slice(idx + 1).trim();
                if (name) jar.cookies.set(name, value);
            });
        return jar;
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

// axios 新版不接受 header 值为 undefined，置空即视为移除该请求头
function cleanHeaders(headers) {
    const out = Object.assign({}, headers || {});
    for (const k of Object.keys(out)) {
        if (out[k] === undefined || out[k] === null) delete out[k];
    }
    return out;
}

function baseHeaders(extra) {
    return cleanHeaders(
        Object.assign(
            {
                "User-Agent": UA,
                "Accept-Language": "zh-CN,zh;q=0.9"
            },
            extra || {}
        )
    );
}

async function httpRequest(options, jar) {
    const opts = Object.assign({}, options);
    opts.headers = cleanHeaders(options.headers);
    if (jar) {
        const cookie = jar.header();
        if (cookie) opts.headers.Cookie = cookie;
        else delete opts.headers.Cookie;
    }
    try {
        const response = await axios(opts);
        if (jar) jar.apply(response.headers);
        return { status: response.status, data: response.data, headers: response.headers };
    } catch (e) {
        if (e.response) {
            if (jar) jar.apply(e.response.headers);
            return { status: e.response.status, data: e.response.data, headers: e.response.headers };
        }
        return { status: 0, data: null, headers: null, error: e.message };
    }
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function interactionDelay() {
    return INTERACTION_DELAY_MIN + Math.floor(Math.random() * (INTERACTION_DELAY_MAX - INTERACTION_DELAY_MIN));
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

// 取页面写操作票据：页面根节点 data-mk-ticket，POST 时作为 _t 参数提交
async function fetchPage(jar, url) {
    const res = await httpRequest(
        {
            method: "GET",
            url: url,
            headers: baseHeaders({ Accept: ACCEPT_HTML, Referer: url }),
            timeout: 20000,
            maxRedirects: 5,
            responseType: "text",
            transformResponse: [d => d],
            validateStatus: () => true
        },
        jar
    );
    if (res.status !== 200 || typeof res.data !== "string") {
        return { ok: false, reason: `页面获取失败（${res.status}${res.error ? "，" + res.error : ""}）` };
    }
    const ticketMatch =
        res.data.match(/data-mk-ticket="([^"]+)"/) || res.data.match(/data-mk-ticket='([^']+)'/);
    return { ok: true, html: res.data, ticket: ticketMatch ? ticketMatch[1] : "" };
}

// 账号密码登录，成功后写入 jar
async function loginByEmail(email, password) {
    const jar = new CookieJar();

    const page = await httpRequest(
        {
            method: "GET",
            url: URL_LOGIN,
            headers: baseHeaders({ Accept: ACCEPT_HTML, "Cache-Control": "no-cache" }),
            timeout: 20000,
            maxRedirects: 5,
            responseType: "text",
            transformResponse: [d => d],
            validateStatus: () => true
        },
        jar
    );

    if (page.status !== 200 || typeof page.data !== "string") {
        return { ok: false, reason: `登录页获取失败（${page.status}${page.error ? "，" + page.error : ""}）` };
    }

    const tokenMatch = page.data.match(/name="token"[^>]*value="([^"]+)"/);
    if (!tokenMatch) {
        return { ok: false, reason: "登录页未找到 token 字段，站点可能已改版" };
    }

    const form = new URLSearchParams();
    form.append("token", tokenMatch[1]);
    form.append("email", String(email));
    form.append("password", encryptPassword(password));

    const res = await httpRequest(
        {
            method: "POST",
            url: URL_LOGIN_EMAIL,
            headers: baseHeaders({
                Accept: ACCEPT_HTML,
                "Content-Type": "application/x-www-form-urlencoded",
                Origin: BASE,
                Referer: URL_LOGIN
            }),
            data: form.toString(),
            timeout: 20000,
            maxRedirects: 0,
            responseType: "text",
            transformResponse: [d => d],
            validateStatus: () => true
        },
        jar
    );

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
    if (!jar.header()) {
        return { ok: false, reason: "登录后未取得 Cookie" };
    }
    return { ok: true, jar };
}

// 通过「我的积分」页面校验登录态，同时取该页票据供签到使用
async function checkLogin(jar) {
    const page = await fetchPage(jar, URL_INDEX);
    if (!page.ok) {
        return { ok: false, reason: page.reason };
    }
    if (page.html.indexOf("我的积分") === -1) {
        return { ok: false, reason: "未识别到「我的积分」页面，登录态可能已失效" };
    }
    if (!page.ticket) {
        return { ok: false, reason: "页面未找到写操作票据（data-mk-ticket），站点可能已改版" };
    }
    return { ok: true, ticket: page.ticket };
}

// 带票据的写操作 POST
async function mkPost(jar, url, referer, ticket) {
    const form = new URLSearchParams();
    form.append("_t", ticket);
    form.append("_h", "1");
    const res = await httpRequest(
        {
            method: "POST",
            url: url,
            headers: baseHeaders({
                Accept: "*/*",
                "Content-Type": "application/x-www-form-urlencoded",
                Origin: BASE,
                Referer: referer,
                "X-Requested-With": "XMLHttpRequest"
            }),
            data: form.toString(),
            timeout: 20000,
            responseType: "text",
            transformResponse: [d => d],
            validateStatus: () => true
        },
        jar
    );
    return { status: res.status, body: parseJson(res.data), raw: res.data };
}

// 取票据 → 模拟停留 → POST，保证每次写操作都使用新签发的票据
async function doWrite(jar, pageUrl, apiUrl) {
    const page = await fetchPage(jar, pageUrl);
    if (!page.ok || !page.ticket) {
        return { status: 0, body: null, raw: page.reason || "未取到写操作票据" };
    }
    await sleep(interactionDelay());
    return mkPost(jar, apiUrl, pageUrl, page.ticket);
}

function pickMsg(r, fallback) {
    const msg = (r.body && r.body.msg) || (typeof r.raw === "string" ? r.raw.slice(0, 120) : "");
    return msg || fallback || "未知原因";
}

async function runAccount(jar, tag, opts, login) {
    let success = true;

    if (!login) login = await checkLogin(jar);
    if (!login.ok) {
        console.log(`${tag}登录状态异常：${login.reason}`);
        return false;
    }

    // 每日签到（复用首页票据）
    await sleep(interactionDelay());
    const sign = await mkPost(jar, URL_SIGN, URL_INDEX, login.ticket);
    const signBody = sign.body;
    if (signBody && signBody.status === 200 && signBody.data) {
        const d = signBody.data;
        console.log(
            `${tag}签到成功：+${d.points} 积分，连续 ${d.continuous_days} 天，` +
                `累计 ${d.total} 积分（${d.level_name}，距 ${d.level_next} 还差 ${d.level_need} 分）`
        );
    } else {
        const msg = pickMsg(sign);
        if (/已签到|已经签到|重复签到/.test(msg)) {
            console.log(`${tag}今日已签到（${msg}）`);
        } else {
            console.log(`${tag}签到失败：${msg}`);
            success = false;
        }
    }
    await sleep(1500);

    // 日常红包
    if (opts.redpacket > 0) {
        let got = 0;
        for (let i = 0; i < opts.redpacket; i++) {
            const r = await doWrite(jar, URL_REDPACKET_PAGE, URL_REDPACKET_CLAIM);
            const body = r.body;
            if (!body || body.status !== 200 || !body.data) {
                const msg = pickMsg(r);
                if (/抢完|领完|上限|次数/.test(msg)) {
                    console.log(`${tag}红包结束：${msg}`);
                } else {
                    console.log(`${tag}领红包失败：${msg}`);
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
                console.log(`${tag}第 ${i + 1} 次未领到红包：${d.state || ""}，今日已领 ${d.today || 0} 个`);
            }
            await sleep(1200 + Math.floor(Math.random() * 800));
        }
        console.log(`${tag}红包汇总：尝试 ${opts.redpacket} 次，领到 ${got} 个`);
    }

    // 幸运抽奖（消耗积分，默认关闭）
    if (opts.lottery > 0) {
        for (let i = 0; i < opts.lottery; i++) {
            const r = await doWrite(jar, URL_LOTTERY_PAGE, URL_LOTTERY_DRAW);
            const body = r.body;
            if (!body || body.status !== 200 || !body.data) {
                const msg = pickMsg(r);
                console.log(`${tag}抽奖结束：${msg}`);
                if (/积分不足|次数|已用完/.test(msg)) break;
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
            await notify_result(SCRIPT_NAME, false, "缺少 ONESIGN_ANDNODE_PASSWORD");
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
        await notify_result(SCRIPT_NAME, false, "未配置账号变量");
        process.exit(1);
    }

    const opts = {
        redpacket: getNumber("andnode.redpacket", "ONESIGN_ANDNODE_REDPACKET", 3),
        lottery: getNumber("andnode.lottery", "ONESIGN_ANDNODE_LOTTERY", 0)
    };
    if (opts.redpacket < 0) opts.redpacket = 0;
    if (opts.lottery < 0) opts.lottery = 0;

    const cache = readCookieCache();

    const mode = emails.length ? "账号密码登录" : "Cookie 登录";
    console.log(
        `【${SCRIPT_NAME}】：共 ${accounts.length} 个账号（${mode}），红包 ${opts.redpacket} 次，抽奖 ${opts.lottery} 次`
    );

    for (let i = 0; i < accounts.length; i++) {
        const acc = accounts[i];
        let tag = accounts.length > 1 ? `【账号 ${i + 1}/${accounts.length}】` : "【AndNode】";
        if (acc.email) {
            tag =
                accounts.length > 1
                    ? `【账号 ${i + 1}/${accounts.length} ${maskAccount(acc.email)}】`
                    : `【${maskAccount(acc.email)}】`;
        }

        try {
            let jar = null;
            let login = null;
            if (acc.email) {
                const cached = cache[acc.email];
                if (cached && cached.cookie) {
                    const cachedJar = CookieJar.fromHeader(cached.cookie);
                    const chk = await checkLogin(cachedJar);
                    if (chk.ok) {
                        jar = cachedJar;
                        login = chk;
                        console.log(`${tag}复用本地 Cookie（保存于 ${formatAge(cached.saved_at)}）`);
                    } else {
                        console.log(`${tag}本地 Cookie 已失效（${chk.reason}），重新登录`);
                        dropCookie(cache, acc.email);
                    }
                }
                if (!jar) {
                    if (!acc.password) {
                        console.log(`${tag}缺少密码且无可用 Cookie，跳过`);
                        success = false;
                        continue;
                    }
                    const lr = await loginByEmail(acc.email, acc.password);
                    if (!lr.ok) {
                        console.log(`${tag}登录失败：${lr.reason}`);
                        success = false;
                        continue;
                    }
                    jar = lr.jar;
                }
            } else {
                jar = CookieJar.fromHeader(acc.cookie);
            }
            const ok = await runAccount(jar, tag, opts, login);
            if (acc.email) storeCookie(cache, acc.email, jar);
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
    await notify_result(SCRIPT_NAME, success, success ? "签到完成" : "存在失败项，请查看日志");
    if (!success) process.exit(1);
}

andnode().catch(async err => {
    console.log("未捕获错误:", err.message);
    await notify_result(SCRIPT_NAME, false, `未捕获错误: ${err.message}`);
    process.exit(1);
});
