#!/usr/bin/env python
"""testdesk.py — 把测试用 GUI 窗口放到指定 Windows 虚拟桌面，不打扰用户当前桌面。

用法：
  python tools/testdesk.py list
  python tools/testdesk.py launch [--desktop 5] -- <程序/命令...>
  python tools/testdesk.py move   [--desktop 5] --pid <PID>

说明：
  · launch 先以隐藏方式启动程序，等它建出窗口后把窗口移到目标虚拟桌面，再显示；
    这样窗口不会先弹在用户当前桌面上（只用于 GUI 程序；纯控制台/无头测试直接跑即可）。
  · 默认目标桌面 = 环境变量 QQBOT_TEST_DESKTOP 或 5（第 5 个虚拟桌面）。
  · 依赖已安装的 pyvda（pip install pyvda）。
"""
import argparse
import ctypes
import os
import subprocess
import sys
import time
from ctypes import wintypes as wt

try:
    from pyvda import AppView, VirtualDesktop, get_virtual_desktops
except Exception as e:  # pragma: no cover
    print(f"testdesk: pyvda 不可用：{e}")
    sys.exit(2)

user32 = ctypes.windll.user32
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
user32.GetWindowThreadProcessId.restype = wt.DWORD
user32.GetWindowTextLengthW.argtypes = [wt.HWND]
user32.GetWindowTextLengthW.restype = ctypes.c_int
user32.GetWindow.argtypes = [wt.HWND, wt.UINT]
user32.GetWindow.restype = wt.HWND
user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
user32.ShowWindow.restype = wt.BOOL
user32.EnumWindows.argtypes = [ctypes.c_void_p, wt.LPARAM]
user32.EnumWindows.restype = wt.BOOL
DEFAULT_DESKTOP = int(os.environ.get("QQBOT_TEST_DESKTOP", "5"))


def desktop_obj(n: int):
    vds = get_virtual_desktops()
    for d in vds:
        if d.number == n:
            return d
    raise SystemExit(f"没有编号为 {n} 的虚拟桌面（现有 1..{len(vds)}）")


def top_windows(pid: int):
    """属于 pid 的顶层窗口（含隐藏的），返回 hwnd 列表。"""
    out = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def cb(hwnd, _):
        p = wt.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(p))
        if p.value == pid:
            # 跳过无标题的工具窗口/消息窗口
            ln = user32.GetWindowTextLengthW(hwnd)
            if ln > 0 or user32.GetWindow(hwnd, 4) == 0:  # GW_OWNER=4
                out.append(hwnd)
        return True

    user32.EnumWindows(cb, 0)
    return out


def move_windows(pid: int, desktop) -> int:
    moved = 0
    for h in top_windows(pid):
        try:
            AppView(hwnd=h).move(desktop)
            moved += 1
        except Exception:
            pass
    return moved


def visible_windows():
    """当前所有可见的带标题顶层窗口 hwnd 集合（用于发现转发/打包应用的新窗口）。"""
    out = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def cb(hwnd, _):
        try:
            if user32.IsWindowVisible(hwnd) and user32.GetWindowTextLengthW(hwnd) > 0:
                out.append(hwnd)
        except Exception:
            pass
        return True

    user32.EnumWindows(cb, 0)
    return out


def cmd_list(_a):
    cur = VirtualDesktop.current()
    for d in get_virtual_desktops():
        try:
            nm = d.name or ""
        except Exception:
            nm = ""
        mark = "  <= 当前" if d.id == cur.id else ""
        print(f"{d.number}: {d.id} {nm}{mark}")
    print(f"当前桌面: {cur.number}；默认测试桌面: {DEFAULT_DESKTOP}")
    return 0


def cmd_move(a):
    d = desktop_obj(int(a.desktop))
    n = move_windows(int(a.pid), d)
    print(f"moved {n} window(s) of pid {a.pid} -> desktop {d.number}")
    return 0 if n else 1


def cmd_launch(a):
    if not a.cmd:
        raise SystemExit("launch 需要 -- 后面的命令")
    d = desktop_obj(int(a.desktop))
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 0  # SW_HIDE
    before = set(visible_windows())
    p = subprocess.Popen(a.cmd, startupinfo=si)
    moved = 0
    deadline = time.time() + float(a.wait or 20)
    while time.time() < deadline:
        if p.poll() is not None:
            break
        moved = move_windows(p.pid, d)
        if moved:
            break
        # Win11 的 Store 应用 / 通过别名启动的程序会换 PID（如 notepad.exe）——
        # 找出启动后新出现的可见窗口，把它们挪到目标桌面
        for h in visible_windows():
            if h in before:
                continue
            try:
                AppView(hwnd=h).move(d)
                moved += 1
            except Exception:
                pass
        if moved:
            break
        time.sleep(0.25)
    # 移完再把窗口显示出来（在目标桌面上）
    shown = 0
    if moved:
        time.sleep(0.3)
        for h in top_windows(p.pid):
            try:
                user32.ShowWindow(h, 5)  # SW_SHOW
                shown += 1
            except Exception:
                pass
    print(f"pid={p.pid} moved={moved} shown={shown} -> desktop {d.number}")
    if not moved:
        print("（没找到窗口：可能不是 GUI 程序，或启动太慢；可用 move --pid 再移）")
        return 1
    return 0


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="action", required=True)
    sub.add_parser("list").set_defaults(func=cmd_list)
    m = sub.add_parser("move")
    m.add_argument("--desktop", default=DEFAULT_DESKTOP)
    m.add_argument("--pid", required=True)
    m.set_defaults(func=cmd_move)
    l = sub.add_parser("launch")
    l.add_argument("--desktop", default=DEFAULT_DESKTOP)
    l.add_argument("--wait", default=20)
    l.add_argument("cmd", nargs=argparse.REMAINDER)
    l.set_defaults(func=cmd_launch)
    a = ap.parse_args()
    if getattr(a, "cmd", None) and a.cmd and a.cmd[0] == "--":
        a.cmd = a.cmd[1:]
    return a.func(a)


if __name__ == "__main__":
    sys.exit(main())
