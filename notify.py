#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
公共通知模块（不参与调度，供各脚本 import）
通知走呆呆面板自身已配置的渠道，脚本不直连任何第三方推送服务。

呆呆面板约定：脚本输出经 systemd-cat 写入 journal，面板读取本次运行的
完整日志并在其中识别「通知内容」，各脚本统一以「【站点名】结果」作为
结果的最后一行，面板据此推送。所以脚本只需打印结果，无需调用推送接口，
也就不会与面板告警重复（同一条日志只推送一次）。

用法：
    from notify import notify_result
    notify_result('站点名', True, '签到完成')
"""
import os


def _split(value):
    if not value:
        return []
    return [v.strip() for v in value.replace('&', '#').split('#') if v.strip()]


def build_message(script_name, success, extra=''):
    """生成统一的结果文本，供面板识别推送"""
    status = '成功' if success else '失败'
    lines = []
    if extra:
        lines.append(f'详情：{extra}')
    lines.append(f'【{script_name}】{status}')
    return '\n'.join(lines)


def notify_result(script_name, success, extra=''):
    """打印结果供呆呆面板推送。每个脚本退出前只调用一次，永不抛异常"""
    try:
        print(build_message(script_name, success, extra))
    except Exception as e:
        print(f'[通知] 输出异常: {e}')
    return 1


if __name__ == '__main__':
    print("【通知模块】本文件为公共模块，请勿作为独立任务调度")
