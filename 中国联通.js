/*
抓包：请求 m.client.10010.com/clientMyPage/v1/api/aggregateFloorData → Request Headers → Cookie
必填：ONESIGN_UNICOM_COOKIE（完整 Cookie，含 ecs_token/t3_token 等）
可选：ONESIGN_UNICOM_PHONE（手机号） / ONESIGN_UNICOM_DEVICEID / ONESIGN_UNICOM_APPID

cron: 0 9 * * *
new Env('中国联通签到');
*/

const axios = require("axios");
const SCRIPT_NAME = "中国联通";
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

const phone = getConfig("unicom.phone", "ONESIGN_UNICOM_PHONE");
const deviceId = getConfig("unicom.deviceId", "ONESIGN_UNICOM_DEVICEID");
const appId = getConfig("unicom.appId", "ONESIGN_UNICOM_APPID");
const sessionCookie = getConfig("unicom.cookie", "ONESIGN_UNICOM_COOKIE");
const clientVersion = "iphone_c@13.0200";
const deviceModel = "iPhone17,2";

const { notify_result } = (() => {
    try {
        const mod = require("./notify.js");
        return { notify_result: mod.notify_result };
    } catch (e) {
        return { notify_result: () => { console.log("[通知] 未找到 notify.js，跳过推送"); return 0; } };
    }
})();

const nativeUa = "ChinaUnicom4.x/13.2 (com.chinaunicom.mobilebusiness; build:26; iOS 27.2.1) Alamofire/4.7.3 unicom{version:iphone_c@13.0200}";

const webviewUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)  unicom{version:iphone_c@13.0200};ltst;OSVersion/27.2.1";

const loginHeaders = {
    "User-Agent": nativeUa,
    "Content-Type": "application/json; charset=utf-8",
};

const signHeaders = {
    "User-Agent": webviewUa,
    "Content-Type": "application/x-www-form-urlencoded",
    "Origin": "https://img.client.10010.com",
    "Referer": "https://img.client.10010.com/SigininApp/index.html?cdncachetime=2978647&channel=shouye&webViewNavIsHidden=webViewNavIsHidden",
    "X-Requested-With": "com.chinaunicom.mobilebusiness",
};

let cookie = "";

function getCookieValue(cookieHeader, name) {
    const match = String(cookieHeader || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match ? match[1] : "";
}

function mergeCookies(baseCookie, setCookieValues) {
    const cookies = new Map();
    String(baseCookie || "").split(";").forEach((item) => {
        const pair = item.trim();
        const separator = pair.indexOf("=");
        if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    });
    (setCookieValues || []).forEach((item) => {
        const pair = String(item).split(";")[0].trim();
        const separator = pair.indexOf("=");
        if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    });
    return [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

function getErrorMessage(err) {
    if (err && err.response) {
        return `HTTP ${err.response.status} ${JSON.stringify(err.response.data)}`;
    }
    return err && err.message ? err.message : "未知错误";
}

async function onlineLogin() {
    try {
        const headers = { ...loginHeaders };
        if (sessionCookie) {
            headers["Cookie"] = sessionCookie;
        }
        const res = await axios.post(
            "https://m.client.10010.com/clientMyPage/v1/api/aggregateFloorData",
            {
                deviceModel,
                appUUID: deviceId || getCookieValue(sessionCookie, "devicedId") || getCookieValue(sessionCookie, "d_deviceCode"),
                latitude: "",
                longitude: "",
                adCode: "",
                materialInfo: [],
                clientVersion,
            },
            { headers, timeout: 20000 }
        );
        cookie = sessionCookie || "";
        if (res.headers && res.headers["set-cookie"]) {
            cookie = mergeCookies(cookie, res.headers["set-cookie"]);
        }
        if (res.data && res.data.code === "0000") {
            console.log("登录成功");
            return true;
        }
        console.log("登录失败: " + JSON.stringify(res.data));
        return false;
    } catch (err) {
        console.log(`登录接口请求失败: ${getErrorMessage(err)}`);
        return false;
    }
}

async function signboard() {
    try {
        const res = await axios.post(
            "https://act.10010.com/SigninApp/convert/signboard",
            "",
            { headers: { ...signHeaders, Cookie: cookie }, timeout: 20000 }
        );
        if (res.data && res.data.status === "0000") {
            console.log("签到成功");
            return true;
        }
        const msg = (res.data && res.data.msg) || "未知错误";
        if (msg.indexOf("已经签到") > -1 || msg.indexOf("已签到") > -1 || msg.indexOf("重复") > -1) {
            console.log("今日已签到");
            return true;
        }
        console.log(`签到失败: ${msg}`);
        return false;
    } catch (err) {
        console.log(`签到接口请求失败: ${getErrorMessage(err)}`);
        return false;
    }
}

async function getIntegral() {
    try {
        const res = await axios.get(
            "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getIntegral",
            { headers: { ...signHeaders, Cookie: cookie }, timeout: 20000 }
        );
        if (res.data && res.data.code === "0000" && res.data.data) {
            return res.data.data.integralTotal || "0";
        }
        return null;
    } catch (err) {
        return null;
    }
}

async function getTaskList(type) {
    try {
        const res = await axios.get(
            `https://activity.10010.com/sixPalaceGridTurntableLottery/task/taskList?type=${type}`,
            { headers: { ...signHeaders, Cookie: cookie }, timeout: 20000 }
        );
        if (res.data && res.data.code === "0000" && res.data.data && res.data.data.taskList) {
            return res.data.data.taskList;
        }
        console.log(`获取任务列表(type=${type})失败: ${res.data && res.data.desc || "未知错误"}`);
        return [];
    } catch (err) {
        console.log(`获取任务列表(type=${type})请求失败`);
        return [];
    }
}

async function completeTask(taskId) {
    try {
        const res = await axios.get(
            `https://activity.10010.com/sixPalaceGridTurntableLottery/task/completeTask?taskId=${taskId}&orderId=&systemCode=QDQD`,
            { headers: { ...signHeaders, Cookie: cookie }, timeout: 20000 }
        );
        if (res.data && res.data.code === "0000") {
            return true;
        }
        console.log(`  完成任务失败: ${res.data && res.data.desc || "未知错误"}`);
        return false;
    } catch (err) {
        console.log(`  完成任务请求失败`);
        return false;
    }
}

async function getTaskReward(taskId) {
    try {
        const res = await axios.get(
            `https://activity.10010.com/sixPalaceGridTurntableLottery/task/getTaskReward?taskId=${taskId}`,
            { headers: { ...signHeaders, Cookie: cookie }, timeout: 20000 }
        );
        if (res.data && res.data.code === "0000" && res.data.data) {
            const d = res.data.data;
            const prize = d.prizeCount || "";
            const name = d.prizeName || "奖励";
            console.log(`  奖励领取成功: ${name} ${prize ? "+" + prize + "元" : ""}`);
            return true;
        }
        console.log(`  奖励领取失败: ${res.data && res.data.desc || "未知错误"}`);
        return false;
    } catch (err) {
        console.log(`  奖励领取请求失败`);
        return false;
    }
}

async function processTasks() {
    console.log("【中国联通】：开始处理任务...");
    const taskTypes = [0, 1, 2, 4];
    const allTaskLists = await Promise.all(taskTypes.map((t) => getTaskList(t)));
    const allTasks = allTaskLists.flat();

    const seen = new Set();
    const uniqueTasks = allTasks.filter((t) => {
        if (!t || !t.id) return false;
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
    });

    const pendingTasks = uniqueTasks.filter((t) => t.taskState === "1");
    if (pendingTasks.length === 0) {
        console.log("所有任务已完成");
        console.log("【中国联通】：任务处理完成");
        return true;
    }

    const skipTaskTypes = ["8"];
    const skippable = pendingTasks.filter((t) => skipTaskTypes.includes(t.taskType));
    const actionable = pendingTasks.filter((t) => !skipTaskTypes.includes(t.taskType));

    console.log(`共 ${uniqueTasks.length} 个任务，${pendingTasks.length} 个待完成`);
    if (skippable.length > 0) {
        const names = skippable.map((t) => t.taskName).join("、");
        console.log(`跳过 ${skippable.length} 个需手动操作的任务: ${names}`);
    }

    if (actionable.length === 0) {
        console.log("无可自动完成的任务");
        console.log("【中国联通】：任务处理完成");
        return true;
    }

    let doneCount = 0;
    for (const task of actionable) {
        console.log(`处理任务: ${task.taskName} (${task.id})`);
        const completed = await completeTask(task.id);
        if (completed) {
            await getTaskReward(task.id);
            doneCount++;
        }
    }
    console.log(`任务处理完成: ${doneCount}/${actionable.length} 个成功`);
    console.log("【中国联通】：任务处理完成");
    return doneCount > 0;
}

async function unicom() {
    let success = true;
    console.log("【中国联通】：开始签到...");

    // 随机延迟 1~30 分钟（本地验证时暂时注释）
    // const __delay = Math.floor(Math.random() * 1740) + 60;
    // console.log(`【中国联通】随机延迟 ${Math.round(__delay / 60)} 分钟`);
    // await new Promise(r => setTimeout(r, __delay * 1000));

    if (!sessionCookie) {
        console.log("【中国联通】：未配置 ONESIGN_UNICOM_COOKIE");
        success = false;
    } else {
        const loginOk = await onlineLogin();
        if (!loginOk) {
            console.log("【中国联通】：登录失败，请检查cookie");
            success = false;
        } else {
            const signOk = await signboard();
            if (!signOk) {
                console.log("【中国联通】：签到失败");
                success = false;
            } else {
                const points = await getIntegral();
                if (points !== null) {
                    console.log(`当前积分: ${points}`);
                }
                console.log("【中国联通】：签到完成");
            }
            if (success) {
                const tasksOk = await processTasks();
                if (!tasksOk) {
                    console.log("【中国联通】：任务处理存在失败");
                    success = false;
                }
            }
        }
    }
    if (!success) {
        console.log("【中国联通】：执行结束，退出码 1");
        await notify_result(SCRIPT_NAME, false, "签到或任务执行失败，请查看日志");
        process.exit(1);
    }
    await notify_result(SCRIPT_NAME, true, "签到完成");
}

unicom().catch(async (err) => {
    console.log("未捕获错误:", err && err.message);
    await notify_result(SCRIPT_NAME, false, `未捕获错误: ${err && err.message}`);
    process.exit(1);
});
