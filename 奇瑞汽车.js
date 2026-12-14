/**
 * 抓包：奇瑞汽车 app → 我的 → 签到 → 获取 Authorization 和前端加密 key
 * 变量：ONESIGN_CHERY_TOKEN（Authorization 值，多账号用 @、换行、# 或 & 分隔）
 * 变量：ONESIGN_CHERY_AES_KEY（前端 JS 中 CryptoJS.enc.Base64.parse(...) 的 Base64 key）
 *
 * cron: 0 7 * * *
 * new Env('奇瑞汽车签到');
 */

const axios = require("axios");
const CryptoJS = require("crypto-js");
const SCRIPT_NAME = "奇瑞汽车";
const CHERY_API_BASE = "https://mobile-consumer-sapp.chery.cn";
const { notify_result } = require("./notify.js");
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
                let value = config;
                for (const configKey of keys) {
                    if (value && typeof value === "object") value = value[configKey];
                    else return undefined;
                }
                return value;
            }
        } catch (error) {}
        return undefined;
    }
    return { getConfig };
})();

function normalizeToken(value) {
    return String(value || "").trim().replace(/^Bearer\s+/i, "");
}

function parseAesKey(value) {
    const normalized = String(value || "")
        .trim()
        .replace(/\s/g, "")
        .replace(/-/g, "+")
        .replace(/_/g, "/");
    if (!normalized) throw new Error("未配置 ONESIGN_CHERY_AES_KEY");
    const padding = normalized.endsWith("=") ? "" : "=".repeat((4 - normalized.length % 4) % 4);
    const key = CryptoJS.enc.Base64.parse(normalized + padding);
    if (![16, 24, 32].includes(key.sigBytes)) {
        throw new Error("ONESIGN_CHERY_AES_KEY 解码后必须为 16、24 或 32 字节");
    }
    return key;
}

function encryptPayload(value, aesKey) {
    const iv = CryptoJS.lib.WordArray.random(16);
    const encrypted = CryptoJS.AES.encrypt(value, aesKey, {
        iv,
        mode: CryptoJS.mode.CBC,
        padding: CryptoJS.pad.Pkcs7,
    });
    const payload = CryptoJS.lib.WordArray.create();
    payload.concat(iv);
    payload.concat(encrypted.ciphertext);
    return CryptoJS.enc.Base64.stringify(payload).replace(/\+/g, "-");
}

function buildEncryptedUrl(path, token, aesKey) {
    const [baseUrl, existingQuery = ""] = path.split("?");
    const query = [
        existingQuery,
        `access_token=${encodeURIComponent(token)}`,
    ].filter(Boolean).join("&");
    return `${CHERY_API_BASE}${baseUrl}?encryptParam=${encryptPayload(query, aesKey)}`;
}

function buildHeaders(token) {
    return {
        "Host": "mobile-consumer-sapp.chery.cn",
        "Authorization": `Bearer ${token}`,
        "Accept": "*/*",
        "accept-language": "zh-CN,zh",
        "User-Agent": "ios/1.0.0",
        "Content-Type": "application/json",
        "Origin": "https://hybrid-sapp.chery.cn",
        "Referer": "https://hybrid-sapp.chery.cn/",
        "encryptFlag": "true",
    };
}

async function httpRequest(options) {
    try {
        const response = await axios({ timeout: 60000, ...options });
        return { status: response.status, data: response.data };
    } catch (error) {
        if (error.response) {
            return { status: error.response.status, data: error.response.data };
        }
        return { status: 0, data: null, error: error.message };
    }
}

function responseMessage(result) {
    return result?.data?.message || result?.error || `HTTP ${result?.status || 0}`;
}

async function callApi({ method = "GET", path, token, aesKey, payload }) {
    const options = {
        method,
        url: buildEncryptedUrl(path, token, aesKey),
        headers: buildHeaders(token),
    };
    if (method !== "GET" && payload !== undefined) {
        options.data = encryptPayload(JSON.stringify(payload), aesKey);
    }
    const result = await httpRequest(options);
    if (result.status !== 200) {
        throw new Error(responseMessage(result));
    }
    const body = result.data;
    if (!body || typeof body !== "object" || !Object.prototype.hasOwnProperty.call(body, "status")) {
        throw new Error("接口响应格式无效");
    }
    const apiStatus = Number(body.status);
    if (![0, 200].includes(apiStatus)) {
        throw new Error(body.message || `接口状态 ${body.status}`);
    }
    return body.data;
}

async function getDailyStatus(token, aesKey) {
    return callApi({
        path: "/web/task/record/sign-in/daily?taskCode=SignUp01",
        token,
        aesKey,
    });
}

async function processAccount(token, aesKey, accountIndex) {
    const before = await getDailyStatus(token, aesKey);
    if (!before || typeof before.continualDays !== "number") {
        throw new Error("签到状态响应无效");
    }

    if (before.todayCompleted) {
        return `账号[${accountIndex}] 今日已签到，连续 ${before.continualDays} 天`;
    }

    await callApi({
        method: "POST",
        path: "/web/event/trigger",
        token,
        aesKey,
        payload: { eventCode: "SJ10002" },
    });
    await new Promise(resolve => setTimeout(resolve, 1000));

    const after = await getDailyStatus(token, aesKey);
    if (!after?.todayCompleted || typeof after.continualDays !== "number") {
        throw new Error("签到后状态未确认完成");
    }
    return `账号[${accountIndex}] 签到完成，连续 ${after.continualDays} 天`;
}

function isTruthy(value) {
    return /^(1|true|yes|on)$/i.test(String(value || "").trim());
}

async function chery() {
    let success = true;
    const details = [];
    console.log("【奇瑞汽车】：开始签到...");

    const tokenConfig = getConfig("chery.token", "ONESIGN_CHERY_TOKEN");
    const aesKeyConfig = getConfig("chery.aesKey", "ONESIGN_CHERY_AES_KEY")
        || getConfig("chery.encryptKey", "ONESIGN_CHERY_ENCRYPT_KEY");
    if (!tokenConfig) {
        details.push("未配置 ONESIGN_CHERY_TOKEN");
        await notify_result(SCRIPT_NAME, false, details.join("；"));
        process.exit(1);
    }

    let aesKey;
    try {
        aesKey = parseAesKey(aesKeyConfig);
    } catch (error) {
        details.push(error.message);
        await notify_result(SCRIPT_NAME, false, details.join("；"));
        process.exit(1);
    }

    const tokens = String(tokenConfig)
        .split(/[@\r\n#&]+/)
        .map(normalizeToken)
        .filter(Boolean);
    if (!tokens.length) {
        details.push("ONESIGN_CHERY_TOKEN 中没有有效账号");
        await notify_result(SCRIPT_NAME, false, details.join("；"));
        process.exit(1);
    }

    const skipDelay = isTruthy(getConfig("chery.skipDelay", "ONESIGN_CHERY_SKIP_DELAY"));
    if (!skipDelay) {
        const delaySeconds = Math.floor(Math.random() * 1740) + 60;
        console.log(`【奇瑞汽车】随机延迟 ${Math.ceil(delaySeconds / 60)} 分钟`);
        await new Promise(resolve => setTimeout(resolve, delaySeconds * 1000));
    }

    for (let index = 0; index < tokens.length; index++) {
        const accountIndex = index + 1;
        console.log(`----- 账号[${accountIndex}]开始执行 -----`);
        try {
            const detail = await processAccount(tokens[index], aesKey, accountIndex);
            console.log(detail);
            details.push(detail);
        } catch (error) {
            const detail = `账号[${accountIndex}] ${error.message}`;
            console.log(detail);
            details.push(detail);
            success = false;
        }
        if (index < tokens.length - 1) {
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }

    await notify_result(SCRIPT_NAME, success, details.join("；"));
    if (!success) process.exit(1);
}

chery().catch(async error => {
    console.log("未捕获错误:", error.message);
    await notify_result(SCRIPT_NAME, false, `未捕获错误: ${error.message}`);
    process.exit(1);
});
