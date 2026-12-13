/*
公共通知模块（不参与调度，供各脚本 require）
通知走呆呆面板自身已配置的渠道，脚本不直连任何第三方推送服务。

呆呆面板约定：脚本输出经 systemd-cat 写入 journal，面板读取本次运行的
完整日志并在其中识别「通知内容」，各脚本统一以「【站点名】结果」作为
结果的最后一行，面板据此推送。所以脚本只需打印结果，无需调用推送接口，
也就不会与面板告警重复（同一条日志只推送一次）。

用法：
    const { notify_result } = require('./notify.js');
    await notify_result('站点名', true, '签到完成');
*/

function buildMessage(scriptName, success, extra = "") {
    const status = success ? "成功" : "失败";
    const lines = [];
    if (extra) lines.push(`详情：${extra}`);
    lines.push(`【${scriptName}】${status}`);
    return lines.join("\n");
}

async function notify_result(scriptName, success, extra = "") {
    try {
        console.log(buildMessage(scriptName, success, extra));
    } catch (e) {
        console.log("[通知] 输出异常:", e && e.message);
    }
    return 1;
}

module.exports = { notify_result, buildMessage };

if (require.main === module) {
    console.log("【通知模块】本文件为公共模块，请勿作为独立任务调度");
}
