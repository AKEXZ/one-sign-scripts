#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
TeleAI 账号会话保活脚本（适配呆呆面板长期运行）

变量：ONESIGN_TELEAI_TOKEN（X-Token 值）
可选：ONESIGN_TELEAI_HEARTBEAT_ONCE=1（仅执行一次心跳，用于测试）
      ONESIGN_TELEAI_HEARTBEAT_SKIP_DELAY=1（跳过首次随机等待，用于测试）

逻辑：持续调用 auth-info 轻量接口；每次成功或失败后随机等待 25~45 分钟。

cron: */30 * * * *
new Env('TeleAI保活');
"""
import os
import random
import sys
import time
import uuid

import requests


SCRIPT_NAME = "TeleAI保活"
TOKEN = os.environ.get("ONESIGN_TELEAI_TOKEN", "").strip()
BASE_URL = "https://agent.teleai.com.cn"
HEARTBEAT_URL = f"{BASE_URL}/superCowork/sapi/api/v1/user/auth-info"
DEVICE_ID = "01a1ec66-f709-7d89-8457-d4db9e1be5c5"
APP_VERSION = "3.2.0-rc.1"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15"
)
ONCE = os.environ.get("ONESIGN_TELEAI_HEARTBEAT_ONCE", "").lower() in {"1", "true", "yes"}
SKIP_FIRST_DELAY = os.environ.get(
    "ONESIGN_TELEAI_HEARTBEAT_SKIP_DELAY", ""
).lower() in {"1", "true", "yes"}


def log(message):
    print(f"【{SCRIPT_NAME}】{message}", flush=True)


def build_headers():
    return {
        "Host": "agent.teleai.com.cn",
        "User-Agent": USER_AGENT,
        "Accept": "*/*",
        "Accept-Language": "zh-CN,zh-Hans;q=0.9",
        "Content-Type": "application/json",
        "X-Token": TOKEN,
        "X-Timestamp": str(int(time.time())),
        "X-Nonce": str(uuid.uuid4()),
        "X-OS-Type": "web",
        "X-App-Version": APP_VERSION,
        "X-Channel-Id": "",
        "X-Runtime-Env": "",
        "X-SuperAgent-Device-Id": DEVICE_ID,
        "Referer": "https://agent.teleai.com.cn/teleagent",
        "Cookie": f"x-token={TOKEN}",
    }


def heartbeat():
    try:
        response = requests.get(HEARTBEAT_URL, headers=build_headers(), timeout=20)
        response.raise_for_status()
        body = response.json()
        code = body.get("code")
        message = body.get("msg") or body.get("message") or "success"
        log(f"心跳完成 code={code} message={message}")
        return code == 200
    except Exception as exc:
        log(f"心跳失败：{exc}")
        return False


def random_interval():
    return random.randint(25 * 60, 45 * 60)


def main():
    if not TOKEN:
        log("未配置 ONESIGN_TELEAI_TOKEN")
        if ONCE:
            sys.exit(1)
        time.sleep(300)
        return

    if not SKIP_FIRST_DELAY:
        delay = random_interval()
        log(f"下次心跳等待 {delay // 60} 分 {delay % 60} 秒")
        time.sleep(delay)

    heartbeat()

    if ONCE:
        return

    while True:
        delay = random_interval()
        log(f"下次心跳等待 {delay // 60} 分 {delay % 60} 秒")
        time.sleep(delay)
        heartbeat()


if __name__ == "__main__":
    main()
