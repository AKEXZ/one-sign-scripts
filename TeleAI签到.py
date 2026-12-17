#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
抓包：TeleAI → 福利社页面 → 任意请求头中复制 X-Token 的值（Cookie 中 x-token 与之一致）
变量：ONESIGN_TELEAI_TOKEN（X-Token 值，多账号用 # 或 & 分隔）

逻辑：
  1. GET checkDayTask?theme=light 拉取签到任务列表（data.activity_data）
     - 取 action_type=api 的签到任务
     - action_status=completed：今日已领，结束
     - action_status=fixed / incomplete：调用 checkTask?type=daily_login
  2. 请求头携带 X-Token / X-Timestamp(秒) / X-Nonce / X-OS-Type / X-App-Version 等
  3. 签到后再次查询，确认 action_status=completed 才算成功

cron: 5 7 * * *
new Env('TeleAI每日签到')
"""
import os
import sys
import time
import uuid
import requests
from urllib.parse import urljoin
from requests.packages.urllib3.exceptions import InsecureRequestWarning

requests.packages.urllib3.disable_warnings(InsecureRequestWarning)

try:
    from notify import notify_result
except ImportError:
    def notify_result(*args, **kwargs):
        print("[通知] 未找到 notify.py，跳过推送")
        return 0

# 随机延迟 1~30 分钟；本地测试可设置 ONESIGN_TELEAI_SKIP_DELAY=1
import random
if os.environ.get('ONESIGN_TELEAI_SKIP_DELAY', '').lower() not in {'1', 'true', 'yes'}:
    _delay = random.randint(60, 1800)
    print(f"【TeleAI】随机延迟 {_delay // 60} 分 {_delay % 60} 秒")
    time.sleep(_delay)

SCRIPT_NAME = "TeleAI"
BASE_URL = "https://agent.teleai.com.cn"
QUERY_PATH = "/superCowork/sapi/user/portal/companyStore/v3/checkDayTask?theme=light"
DEFAULT_JUMP_URL = "/superCowork/sapi/user/portal/companyStore/checkTask?type=daily_login"
DEVICE_ID = "01a1ec66-f709-7d89-8457-d4db9e1be5c5"
APP_VERSION = "3.2.0-rc.1"
success = True


class RUN:
    def __init__(self, info, index):
        self.token = info.strip()
        self.index = index + 1
        self.s = requests.session()
        self.s.verify = False
        self.headers = {
            'Host': 'agent.teleai.com.cn',
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15',
            'Accept': '*/*',
            'Accept-Language': 'zh-CN,zh-Hans;q=0.9',
            'Content-Type': 'application/json',
            'X-Token': self.token,
            'X-OS-Type': 'web',
            'X-App-Version': APP_VERSION,
            'X-Channel-Id': '',
            'X-Runtime-Env': '',
            'X-SuperAgent-Device-Id': DEVICE_ID,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
            'Priority': 'u=3, i',
            'Referer': 'https://agent.teleai.com.cn/teleagent',
            'Cookie': f'x-token={self.token}',
        }

    def auth_headers(self):
        headers = self.headers.copy()
        headers['X-Timestamp'] = str(int(time.time()))
        headers['X-Nonce'] = str(uuid.uuid4())
        return headers

    def do_request(self, url):
        try:
            response = self.s.get(url, headers=self.auth_headers(), timeout=20)
            response.raise_for_status()
            return response.json()
        except Exception as e:
            print(f"请求错误: {e}")
            return None

    def query_task(self):
        print('>>>>>>查询签到状态')
        try:
            response = self.do_request(urljoin(BASE_URL, QUERY_PATH))
            if not response:
                return None
            if response.get('code') != 200:
                msg = response.get('msg') or response.get('message') or str(response)
                print(f"查询签到状态失败: {msg}")
                return None
            task = self.parse_task(response)
            if not task:
                print("未找到签到任务，接口结构可能已变更")
                return None
            status = task.get('action_status', '')
            jump_url = task.get('jump_url', '')
            if status == 'completed':
                print("今日已签到，无需重复领取")
            elif status in {'fixed', 'incomplete'}:
                print("今日未签到，可以领取")
            else:
                print(f"任务状态未知: {status}")
            task['jump_url'] = jump_url or DEFAULT_JUMP_URL
            return task
        except Exception as e:
            print(f"查询签到状态异常: {e}")
            return None

    @staticmethod
    def parse_task(response):
        data = response.get('data', response) or {}
        activities = data.get('activity_data', []) if isinstance(data, dict) else []
        if not isinstance(activities, list):
            return {}
        for item in activities:
            if isinstance(item, dict) and item.get('action_type') == 'api' and 'checkTask' in str(item.get('jump_url', '')):
                return item
        for item in activities:
            if isinstance(item, dict) and item.get('action_type') == 'api':
                return item
        return {}

    def do_sign(self, jump_url):
        global success
        print('>>>>>>执行签到')
        try:
            url = jump_url if jump_url.startswith('http') else urljoin(BASE_URL, jump_url)
            response = self.do_request(url)
            if not response:
                success = False
                return False
            if response.get('code') == 200:
                print("签到请求成功，奖励结果以任务状态为准")
                return True
            msg = response.get('msg') or response.get('message') or str(response)
            print(f"签到失败: {msg}")
            success = False
            return False
        except Exception as e:
            print(f"签到异常: {e}")
            success = False
            return False

    def main(self):
        global success
        print(f"\n---------开始执行第{self.index}个账号>>>>>")
        task = self.query_task()
        if not task:
            success = False
            print("无法获取签到状态，请检查 Token 是否有效")
            return False

        status = task.get('action_status', '')
        if status == 'completed':
            return True
        if status in {'fixed', 'incomplete'}:
            if not self.do_sign(task['jump_url']):
                return False
            refreshed = self.query_task()
            if refreshed and refreshed.get('action_status') == 'completed':
                print("签到状态已刷新为 completed")
                return True
            print("签到请求已发送，但状态未刷新为 completed")
            return False

        print(f"未知状态【{status}】，跳过")
        success = False
        return False


if __name__ == '__main__':
    token = os.environ.get('ONESIGN_TELEAI_TOKEN', '')
    if not token:
        print("未配置 ONESIGN_TELEAI_TOKEN 变量")
        print("抓包获取方式：TeleAI → 福利社页面 → 复制请求头中的 X-Token 值")
        notify_result(SCRIPT_NAME, False, "未配置 ONESIGN_TELEAI_TOKEN")
        sys.exit(1)
    tokens = token.replace('&', '#').split('#')
    tokens = [t for t in tokens if t.strip()]
    print(f"共获取到{len(tokens)}个账号")
    try:
        for idx, info in enumerate(tokens):
            RUN(info, idx).main()
    except Exception as e:
        success = False
        print(f"执行异常: {e}")
    if not success:
        print(f'【{SCRIPT_NAME}】：签到失败')
        notify_result(SCRIPT_NAME, False, "签到失败，请查看日志")
        sys.exit(1)
    notify_result(SCRIPT_NAME, True, "签到完成")
