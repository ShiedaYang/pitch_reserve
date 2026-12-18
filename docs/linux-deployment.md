# Windows 与 Linux 部署

运行时需要 Node.js 24+。Windows 默认使用已安装的 Edge；Linux 默认使用 Playwright Chromium，无 DISPLAY 时默认无界面运行。两者共用同一套 Node、SQLite 和网页代码。

## 两端共用的启动与停止

需要 Node.js 24+。Linux 先安装依赖及 Chromium，使用普通服务用户运行：

```sh
npm ci
npx playwright install --with-deps chromium
sh start.sh
```

Windows 使用 `./start.ps1`，Linux 使用 `sh start.sh`；两者调用同一个 Node 启动入口，默认只监听本机 `127.0.0.1:4318`。可共用 `npm start`。运行期间退出或睡眠会停止监测。

| 操作 | Windows PowerShell | Linux shell | 通用 npm |
| --- | --- | --- | --- |
| 默认本机启动 | `./start.ps1` | `sh start.sh` | `npm start` |
| 局域网启动 | `./start.ps1 -Lan` | `sh start.sh --lan` | `npm start -- --lan` |
| 强制仅本机 | `./start.ps1 -Local` | `sh start.sh --local` | `npm start -- --local` |
| 正常停止 | `./stop.ps1` | `sh stop.sh` | `node scripts/stop-server.ts` |

两端保留相同的账号保存、只读扫描、默认表单、通知队列、飞书发送、浏览器重启、人工接管及普通浏览器验证流程。显式命令行选项优先于 PITCH_HOST；无选项时读取 PITCH_HOST，未设置则仅本机。停止脚本读取服务数据目录内的 server.json，支持自定义 PORT；启动和停止时使用同一个 PITCH_DATA_DIR。

## 仅局域网访问

启动前会用实际扫描器的专用浏览器检查运行环境，成功后复用同一上下文；缺少浏览器、系统库或启动环境异常时会退出并打印修复方法，不启动场地重试循环。显式设置 `PITCH_START_PAUSED=1` 时跳过浏览器检查并保持网站监测暂停，适合只打开控制台配置；该选项不会关闭已经启用的飞书通知。

如果日志出现 `Executable doesn't exist ... chromium_headless_shell-...`，表示当前 Playwright 版本要求的无头浏览器没有装在服务用户可见的位置。先停止进程，在项目目录中以运行服务的同一用户执行：

```sh
npm ci
npx playwright install --with-deps chromium
```

再使用原参数启动。完整 `chromium` 安装包含普通浏览器及无头组件；不要把下载步骤整条改成 `sudo npx ...`，否则可能装到 root 的缓存。系统依赖需要提权时按 CLI 提示处理。更新依赖、切换服务用户，或改变 `PLAYWRIGHT_BROWSERS_PATH` 后，应在相同用户与路径设置下重新安装；`npm ci` 本身不会下载浏览器。默认缓存位于服务用户的 `~/.cache/ms-playwright`。安装行为参见 [Playwright 官方说明](https://playwright.dev/docs/browsers#install-browsers)。

局域网模式监听 IPv4 的 0.0.0.0，并在启动日志打印本机地址、每个私有网卡的访问地址，以及允许的网段；不发送 mDNS/UDP 广播，不自动打开防火墙。其他设备使用日志中的 LAN access 地址访问。

默认仅接受本机与服务器私有网卡所属网段的 TCP 对端，拒绝公网地址及其他私有网段。可用 PITCH_LAN_CIDRS 进一步明确允许的 IPv4 私有 CIDR，以逗号分隔，例如：

```sh
PITCH_LAN_CIDRS=192.168.1.0/24 sh start.sh --lan
```

公网 CIDR、0.0.0.0/0 和非法配置会拒绝启动。不会信任 X-Forwarded-For 来放宽来源检查。Host、Origin 与操作令牌校验仍保留；本机 IP 和局域网网卡 IP 自动进入 Host/Origin 白名单。若使用内部域名，可配置 PITCH_PUBLIC_ORIGIN 为对应完整 HTTP(S) 来源，不带路径。

此控制台共享一套扫描账号和管理能力，允许访问的内网用户都属于可信使用者。防火墙应同样仅允许目标 LAN 网段访问该端口，且不要配置公网端口转发；反向代理会使后端看到代理地址，因此代理也必须限制来源。Ubuntu 可参考[官方防火墙说明](https://ubuntu.com/server/docs/how-to/security/firewalls/)。本程序不自动更改系统防火墙。

如果仅需 SSH 隧道，继续使用默认本机模式：

```sh
ssh -L 4318:127.0.0.1:4318 your-user@your-server
```

## 人机验证与人工接管

无界面模式可以监测，但无法让用户看到并完成人机验证。需要人工接管的服务器应配置有界面 Chromium、虚拟显示及受保护的远程桌面，或使用已有图形桌面。程序不会破解验证码。

以已有 Xvfb/noVNC 服务为例，在**同一服务用户、同一 DISPLAY**下启动监测：

```sh
DISPLAY=:99 PITCH_HEADLESS=0 PITCH_MANUAL_BROWSER_URL=http://127.0.0.1:6080/vnc.html npm start
```

noVNC 必须连接到这个 DISPLAY，并限制在回环接口或认证代理后。SSH 隧道可以同时转发控制台和桌面：

```sh
ssh -L 4318:127.0.0.1:4318 -L 6080:127.0.0.1:6080 your-user@your-server
```

局域网用户接管时，PITCH_MANUAL_BROWSER_URL 必须填服务器可达的局域网地址或受保护的内部代理地址，不能填访问者自己的 127.0.0.1。

“账号与接管”和故障提示中的“打开远程浏览器”是配置好的 noVNC 链接，在访问者的浏览器打开。官网正常预订链接仍直接在访问者浏览器打开，与扫描会话分开。官网验证完成后，无操作一分钟会自动检查并恢复监测；验证仍在或页面仍不可读取时保持接管。不要把 `PITCH_MANUAL_BROWSER_URL` 填成普通官网 URL，普通官网标签页不共享服务器的扫描会话。

## 配置与持久化

| 环境变量 | 默认与用途 |
| --- | --- |
| `PORT` | `4318` |
| `PITCH_HOST` | `127.0.0.1`；显式局域网模式为 `0.0.0.0`，也可绑定本机私有 IPv4 |
| `PITCH_LAN_CIDRS` | 默认私有网卡所属网段；可用逗号分隔的私有 IPv4 CIDR 限制访问 |
| `PITCH_BROWSER_EXECUTABLE` | 可选，普通人工验证和自动扫描共用的浏览器可执行文件路径 |
| `PITCH_DATA_DIR` | 项目内 `.local`；可设为服务用户可写的持久目录 |
| `PITCH_HEADLESS` | Windows 默认 `0`；Linux 无 DISPLAY 默认 `1`；显式 `0/1` 可覆盖 |
| `PITCH_BROWSER_CHANNEL` | Windows `msedge`；Linux 默认随 Playwright 安装的 Chromium；可指定 `chrome`、`msedge` 或 `chromium` |
| `PITCH_PUBLIC_ORIGIN` | `http://127.0.0.1:4318`（随 PORT 变化）；反向代理的精确来源，不含路径 |
| `PITCH_MANUAL_BROWSER_URL` | 可选，受保护的远程浏览器桌面 HTTP(S) 地址 |
| `PITCH_ENCRYPTION_KEY` | Linux 可选，32 字节密钥的标准 Base64；不设置时生成 `secrets/master.key` |
| `PITCH_START_PAUSED` | `1` 时暂停网站监测后启动；不会关闭已经启用的飞书发送 |

Windows 保持 DPAPI CurrentUser 加密及旧文件格式。Linux 使用 AES-256-GCM，密文按账号组绑定，密钥目录权限 700、密钥文件 600；凭据及飞书配置共用服务数据目录下的密钥。可由部署环境注入 `PITCH_ENCRYPTION_KEY`，不可把密钥写进 Git、命令行参数或前端。备份应同时保留数据目录与对应密钥；丢失或替换密钥后旧密文无法解密。

Windows 的 DPAPI 密文不能直接在 Linux 解密。迁移时停止旧服务，迁移 SQLite、Council 默认地址文件后，在 Linux 控制台重新保存三组账号及飞书配置；浏览器配置目录与会话不保证跨系统兼容，建议重新登录。新旧实例不要同时发送通知或共用浏览器 profile。

## systemd 示例

先用服务用户安装依赖与 Chromium，并创建可写数据目录。按实际 Node 路径、项目路径、服务用户及局域网网段修改（下面的 192.168.1.0/24 只是示例）：

```ini
[Unit]
Description=Pitch Reserve read-only monitor
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=3

[Service]
Type=simple
User=pitchreserve
WorkingDirectory=/srv/pitch_reserve
Environment=PORT=4318
Environment=PITCH_HOST=0.0.0.0
Environment=PITCH_LAN_CIDRS=192.168.1.0/24
Environment=PITCH_DATA_DIR=/var/lib/pitch_reserve
Environment=PITCH_HEADLESS=1
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning scripts/start-server.ts
MemoryAccounting=yes
MemoryHigh=70%
MemoryMax=75%
MemorySwapMax=0
OOMPolicy=kill
KillMode=mixed
WatchdogSec=180s
WatchdogSignal=SIGKILL
NotifyAccess=all
LimitCORE=0
Restart=on-failure
RestartSec=30
TimeoutStopSec=120
UMask=0077

[Install]
WantedBy=multi-user.target
```

需要人工验证时将 `PITCH_HEADLESS=0`，补充 DISPLAY 和远程浏览器地址，并让图形桌面先于本服务就绪。不要删 profile 来解决验证码。服务收到 SIGTERM 会保存会话后退出；重启会恢复凭据、通知去重与故障记录。

## 验证

```sh
npm run check
node --disable-warning=ExperimentalWarning --test --test-concurrency=1 tests/*.test.ts
node scripts/verify-console.ts
```

最后一项需要控制台已启动；所有发送和配置操作均使用模拟响应。GitHub Actions 的 Windows/Ubuntu 矩阵安装 Chromium 并运行类型检查及测试；矩阵配置本身不代表远端 CI 已运行成功。

## PlayFootball 普通浏览器验证

当自动化浏览器中的 Cloudflare 验证循环、普通浏览器却可正常使用时，控制台账号页提供“普通浏览器验证”。需要 Linux 图形桌面、DISPLAY，以及可访问该桌面的远程会话。验证阶段关闭该网站 Playwright 后，使用同一专用 profile 启动普通 Chromium；不连接自动化或调试协议。人工验证进入日历后关闭专用窗口，空闲检测会接回只读监测。`PITCH_BROWSER_EXECUTABLE` 可为普通验证与自动扫描指定同一浏览器可执行文件。无 DISPLAY 时会明确提示先配置图形桌面，不在无头窗口中重试验证。

`.local/native-verification/playfootball.json` 只记录工具启动的验证进程 ID，避免服务重启后同时占用 profile；程序不会根据该文件杀进程。服务重启时验证窗口可继续保留，关闭后再自动接回；主动暂停不会被覆盖。官网仍可能拒绝接回后的自动化，此时继续人工接管，需要场馆支持的接入方式。

进程保护以验证窗口实际存活为前提。systemd 等管理器可能在停止服务时一并结束子进程，建议先完成人工验证再重启服务；程序下次启动会在验证进程已结束后接回监测，不会尝试控制已经退出的窗口。
## 远程查看服务器浏览器（Ubuntu 直接启动）

`PITCH_HEADLESS=1` 适合无人值守读取，但不会产生可查看的窗口。需要登录、补资料或处理人机验证时，使用下面的虚拟桌面启动方式。Windows 仍使用 `start.ps1`，本机直接操作浏览器；日志、账号、通知和只读监测功能保持一致。

在项目目录，以实际运行服务的普通用户执行一次：

```sh
npm ci
sudo apt-get update
sudo apt-get install -y xvfb x11vnc openbox novnc websockify xauth
npx playwright install --with-deps chromium
mkdir -p .local/desktop
chmod 700 .local/desktop
x11vnc -storepasswd .local/desktop/vnc.pass
chmod 600 .local/desktop/vnc.pass
```

桌面密码在终端交互输入，不放入命令行或控制台配置。若设置了 `PITCH_DATA_DIR`，密码文件应位于该目录的 `desktop/vnc.pass`，不能使用其他账户的目录。

先用 `sh stop.sh` 正常停止原服务（自定义数据目录时传入相同的 `PITCH_DATA_DIR`），然后启动：

```sh
PITCH_HOST='<服务器的局域网IP>' \
PITCH_LAN_CIDRS='<允许访问的客户端或代理CIDR>' \
PITCH_PUBLIC_ORIGIN='http://<用户访问的主机>:<对外端口>' \
sh start-desktop.sh
```

这个脚本设置专用 `DISPLAY=:99`、私有 Xauthority 和 `PITCH_HEADLESS=0`，依次启动 Xvfb、Openbox、x11vnc、websockify，再启动原控制台。桌面密码开启；X11 禁止 TCP。VNC 5901 和 noVNC 6080 仅在 loopback 监听，不需要开放这些端口。通过现有控制台的 `/desktop/` 访问桌面，并沿用控制台的来源、Host 与局域网访问限制。它有权限操作该服务用户的浏览器和已登录会话，仅给可信内网用户访问。

进入“账号与接管 → 服务器浏览器 → 打开远程浏览器”，输入桌面密码。需要操作哪个网站，先点击该网站的“手动接管”。PlayFootball 验证循环时点击“普通浏览器验证”；手动验证后关闭**整个专用验证窗口**，工具会接回读取。工具不会代答验证码。虚拟桌面不会保证官网放行服务器 IP，持续拒绝时仍需联系官网。

`Ctrl+C` 或 `sh stop.sh` 会先停止控制台并保存会话，再关闭这次启动的桌面子进程。普通验证窗口仍开着时请先正常关闭。不要重复启动相同 display/端口；脚本会检查冲突，不关闭其他进程。可用 `PITCH_DESKTOP_DISPLAY`、`PITCH_VNC_PORT`、`PITCH_DESKTOP_PORT` 调整；noVNC 安装位置可用 `PITCH_NOVNC_DIR` 指定。当前为前台启动，关闭 SSH 会话前应使用 tmux，或按下文配置服务管理器。

SSH 运行时可先执行 `tmux new-session -A -s pitch`，再在该会话中启动本机部署脚本或 `sh start-desktop.sh`。保持服务运行并离开画面的方法是按 `Ctrl+B`，松开后按 `D`；不是 `Ctrl+C`。返回画面用 `tmux attach -t pitch`。诊断连接时，使用另一个 SSH 窗口，或先脱离 tmux 后执行诊断，不要停止服务来腾出终端。若服务已停止，直连的 `ECONNREFUSED` 与代理的 `502` 不能用于判断 WebSocket 转发是否正确。

如果经由反向代理访问，代理必须转发 WebSocket，保持外部 Host。Nginx 示例（放入对应 server 的 location；上游与当前部署一致）：

```nginx
location / {
    proxy_pass http://<后端服务器IP>:<后端服务端口>;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    proxy_buffering off;
}
```

以上占位符必须替换为本机实际配置；不要直接执行示例。`PITCH_LAN_CIDRS` 应填写实际连接后端的客户端或代理来源网段，不信任 `X-Forwarded-For`。真实 IP、映射端口和部署脚本只保存在被 Git 忽略的 `.local/` 或 `.env` 中，不写入仓库文档、示例或提交说明。本项目不会修改防火墙或代理配置。WebSocket 配置参考 [noVNC 官方 Nginx 说明](https://github.com/novnc/noVNC/wiki/Proxying-with-nginx)。

如果后端直连 WebSocket 已返回 `101` 并能读取 `RFB` 欢迎消息，而代理入口返回 `404`，应检查 Nginx 的路径匹配及重写。在当前控制台对应的 `server` 块中，可为这条路径添加精确匹配规则；已有相同规则时应替换，不能重复定义：

```nginx
location = /desktop/websockify {
    proxy_pass http://<控制台后端主机>:<后端端口>;
    proxy_http_version 1.1;
    proxy_pass_request_headers on;
    proxy_set_header Host $http_host;
    proxy_set_header Origin $http_origin;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
```

上游使用现有控制台的同一个地址，`proxy_pass` 不带 URI、末尾不加 `/`，使 `/desktop/websockify` 原样到达控制台。真实地址只放服务器 Nginx 配置中，不复制到项目。修改后在 Nginx 所在机器执行 `sudo nginx -t && sudo systemctl reload nginx`，并保持控制台运行后再测试。

当前“检查远程桌面连接”检查的是 noVNC 网页可达性，成功仍需进一步验证 WebSocket 和 VNC 通道。网页上的 `package.json` 404 不一定会阻止连接；若后续仍发起 WebSocket，应该以 WebSocket 握手与 VNC 消息的结果定位问题。`1006` 是异常断开的通用结果，不能单凭它断言是代理、认证或浏览器问题。

## Linux 长期运行的内存隔离

先在虚拟机用 `free -h` 查看实际 RAM。`df -h` 的根分区大小是磁盘容量。在 Multipass 宿主机可用 `multipass get local.<实例名>.memory` 查询给该实例配置的 RAM。

以原服务用户先正常停止已有实例。若希望退出 SSH 后仍运行，在虚拟机为该用户启用 linger，然后用隔离启动器运行原有部署脚本。项目目录和用户权限应与旧实例一致。原启动脚本负责注入私有环境变量及权限配置。

```sh
sudo loginctl enable-linger "$(id -un)"
sh start-isolated.sh .local/run-desktop.sh
systemctl --user status pitch-reserve.service --no-pager
journalctl --user -u pitch-reserve.service -n 30 --no-pager
```

默认 `sh start-isolated.sh` 启动远程桌面。无头部署可传 `sh start-isolated.sh start.sh`，或者传入自己的启动脚本。以 `systemctl --user stop pitch-reserve.service` 停止。这个用户单元在当前开机周期内运行，OOM 后按服务策略恢复。需要随虚拟机开机启动时，可使用上面的 systemd 持久服务示例，并核对内核实际应用的限额。

启动器把监护进程、Node、Chromium 和虚拟桌面子进程放进同一个 cgroup v2。70% 是内核回收软阈值，75% 仍是硬上限，按虚拟机实际 `MemTotal` 计算；该组的 swap 上限为零。触发组内 OOM 时，内核终止该组进程，systemd 等待 30 秒重启，5 分钟内最多尝试启动 3 次。启动器核对内核实际应用的限额及 `memory.oom.group` 后才启动应用。

从旧版更新时，`systemctl --user restart` 会沿用旧临时单元的参数。先停止旧单元，再用原部署脚本重建，才能启用新的软阈值和 systemd 看门狗：

```sh
systemctl --user stop pitch-reserve.service
sh start-isolated.sh .local/run-desktop.sh
```

Windows 的 `start.ps1`、Linux 的 `start.sh` 和远程桌面共用一个独立 Node 监护进程，不增加第三方依赖。每 10 秒直接检查本实例的健康接口，单次限时 5 秒；持续 90 秒无响应后，先尝试正常停止，再清理本实例拥有的子进程，等待 30 秒恢复。普通停止和启动配置错误不会被自动重启。进程清理按父子关系及创建标识选择，不按浏览器名称终止进程。

每 30 秒采样内存，连续两次达到软阈值的 85%、可用内存低于 10% 或出现明显内存停顿时，保存会话并回收一个浏览器，每分钟最多回收一个，至少等 5 分钟并遵守原有检查计划后才重新打开。优先回收空闲浏览器，必要时取消自动扫描；人工接管和人机验证窗口不参与普通内存回收。暂停状态及 PlayFootball 等待期限会传递给恢复后的实例。会话快照使用临时文件加原子替换，保存中断时保留上一份有效快照。

回收 30 秒没有完成，或严重内存压力持续 3 分钟，会触发实例恢复。Linux 从 cgroup 总用量扣除 `memory.stat` 中可回收的 `inactive_file`，结合可用内存和压力指标判断是否回收，避免正常文件缓存反复打断浏览器；监护日志同时保留总用量与工作集。Windows 使用本实例进程树工作集与系统可用内存，软件预算取物理 RAM 的 70% 与 3 GiB 的较小值。这是 Windows 的回收预算，并非 Windows 内核内存硬限制。Linux 内存隔离边界保持不变。

Linux 同时启用 180 秒 systemd 看门狗，仅健康检查成功后发送心跳。即使整个服务组一起陷入回收停顿，systemd 仍可终止该组并按原策略重启。看门狗使用 SIGKILL，关闭核心转储，避免生成包含会话内容的大型内存文件。监护进程只在暂停状态或等待期限变化时，原子更新数据目录的 `runtime-checkpoint.json`；整组异常退出后据此恢复，正常停止时清除。该文件不保存账号、密码或 Cookie。

回收记录可在“运行记录”中标为“运行保护”的条目查看；监护进程自身的记录在数据目录的 `logs/supervisor.log`，超过 2 MiB 轮换一份。恢复后沿用原通知队列与去重记录；启用了管理员通知时，恢复事件进入现有管理员通知流程。

```sh
pitch_group=$(systemctl --user show pitch-reserve.service -p ControlGroup --value)
if [ -n "$pitch_group" ]; then
  for key in memory.current memory.high memory.max memory.swap.max memory.oom.group memory.events; do
    printf '%s\n' "$key"
    cat "/sys/fs/cgroup${pitch_group}/$key"
  done
fi
```

组内 OOM 的保护范围由 Linux 内核保证。宿主机仍需为所有虚拟机的配置内存、各虚拟机进程开销和宿主机服务合计留足物理 RAM。若宿主机需要硬隔离，应由虚拟机管理器从进程启动时把每台虚拟机及其辅助进程放进独立的宿主机内存 cgroup，并确保上层容量覆盖所有分配。客体内的启动器无法配置或验证宿主机的内存隔离。参见 [Linux cgroup v2 内存控制](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files)及 [Multipass 修改内存](https://canonical.com/multipass/docs/latest/how-to-guides/manage-instances/modify-an-instance/#set-the-cpus-ram-or-disk-space-of-an-instance)。

## Ubuntu 的 Chromium 沙箱启动失败

若临时浏览器也报告 `Chromium sandboxing failed` 或 `No usable sandbox`，先确认是普通服务用户，并读取系统开关：

```sh
id -u
sysctl kernel.apparmor_restrict_unprivileged_userns kernel.unprivileged_userns_clone user.max_user_namespaces
```

Ubuntu 24.04 中，如果 AppArmor 用户命名空间限制为 1，而用户命名空间本身已开启且额度非零，可以为实际使用的 Chromium 二进制设置专用策略。以下仅适用于使用 Playwright 自带 Chromium 的 `start-desktop.sh`；自定义浏览器须按真实二进制路径另行配置。

在项目目录，以运行服务的普通用户执行。二进制路径只在本机变量和系统策略中使用，不复制进仓库或提交说明：

```sh
PITCH_CHROME_BIN="$(node --input-type=module -e "import {chromium} from 'playwright'; import {realpathSync} from 'node:fs'; process.stdout.write(realpathSync(chromium.executablePath()));")"
test -x "$PITCH_CHROME_BIN"

sudo tee /etc/apparmor.d/pitch-reserve-chromium >/dev/null <<EOF
abi <abi/4.0>,
include <tunables/global>

profile pitch-reserve-chromium "$PITCH_CHROME_BIN" flags=(unconfined) {
  userns,
}
EOF

sudo apparmor_parser -r /etc/apparmor.d/pitch-reserve-chromium
```

验证浏览器仍启用沙箱，并且不访问官网、不使用已有 profile：

```sh
xvfb-run -a node --input-type=module <<'NODE'
import {chromium} from 'playwright';
let browser;
try {
  browser = await chromium.launch({headless:false, chromiumSandbox:true});
  console.log('SANDBOX_BROWSER_OK');
} catch {
  console.log('SANDBOX_BROWSER_FAILED');
} finally {
  await browser?.close();
}
NODE
```

成功后使用原本机部署脚本启动。失败时继续核对 AppArmor 审计信息与系统策略，不自动关闭 Chromium 沙箱或全局内核限制。该策略仅覆盖当前有界面 Chromium 的精确路径；浏览器更新、切换服务用户、修改浏览器缓存位置或改用独立 headless shell 后，需要按实际二进制重新配置。若管理员需撤销此次配置，先停止服务，再执行 `sudo apparmor_parser -R /etc/apparmor.d/pitch-reserve-chromium` 并移除该专用策略文件。

参考 [Chromium 官方 AppArmor 用户命名空间说明](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)。启动检查会将此故障标为 `SANDBOX_UNAVAILABLE`；显示、权限和 profile 占用分别标为 `DISPLAY_UNAVAILABLE`、`BROWSER_PERMISSION`、`PROFILE_IN_USE`，不回显原始启动参数或凭据。

## 详细运行记录

“运行记录”支持按错误/警告/信息和网站筛选，每页 50 条，保留最近 5000 条 SQLite 记录。每轮检查带编号，记录阶段、耗时、日期覆盖、价格观察、重试次数、问题分类和处理建议。人工接管不等于无场地，仍显示“暂无信息”。

服务端同时写入 `.local/logs/runtime-YYYY-MM-DD.jsonl`（或 `PITCH_DATA_DIR/logs`），按伦敦日期保留 14 天。启动检查失败也写入该日志，方便服务尚未启动时排查。桌面子进程故障记录在 `logs/desktop-session.log`；超过 2 MiB 后下次启动轮换为 `.1`。日志不记录请求正文、密码、Cookie、令牌或网页正文。日志文件写入失败时 SQLite 仍保留记录，页面提示文件写入问题。

GGCB 在 Windows 和 Linux 共用日期恢复逻辑：先完成日期按钮点击，再开始时段响应计时；官网取消旧请求并替换为同一天的新请求时，等待最新请求，整次等待最多为响应期限的两倍。同时限制响应正文和页面遮罩等待；恢复重载前先安装月份请求观察器。内存回收关闭浏览器时立即结束在途等待，不误触发整实例恢复。瞬时错误会在整页恢复后重试同一日期，每轮日期查询最多恢复一次；仍失败就保留已读日期和未放号标签，结束后续日期查询，等待下一轮。HTTP 403、429 或明确验证响应会直接停止本轮，不连续刷新。

Tower Hamlets 自动重新登录会重新访问官方登录入口，确认成功后丢弃过期的自动表单，重新应用已保存的默认资料。临时登录失败的最短等待按 5、10、20、40、60 分钟逐步延长，并遵守原有检查计划；人工登录成功后会清除旧退避期限。账号或安全验证需要人工处理时暂停自动提交。登录故障和部分日期查询失败均进入现有管理员通知队列，飞书送达或失败会记录在 `ADMIN_DELIVERY` 阶段。

PlayFootball 保留仍可用的日历，通过官网周控件刷新库存；不按一天的固定期限重载页面，不随机更换请求头。网站要求人机验证时保留人工接管与管理员提醒；网站设置的验证有效期不能由客户端延长。

GGCB 日志区分 `DAY_NO_REQUEST`（点击后未发请求）、`DAY_DATE_MISMATCH`（请求或页面日期不符）、`DAY_NETWORK_ERROR`（网络或正文接收失败）、`DAY_BODY_TIMEOUT`（已收到响应头但正文未完成）、`DAY_CLICK_TIMEOUT`、`DAY_UI_TIMEOUT` 和 HTTP 状态。官网已经显示月份可用性错误时记录 `MONTH_UNAVAILABLE`，不继续等待旧日历遮罩。诊断不保存请求表单、Cookie、验证令牌或响应正文。

### 持续故障和恢复

- “上次检查”包括失败的扫描。“上次读到日历”只在至少一个目标日期有明确结果时更新，无可订时段也算成功读取。升级时从现有扫描记录补全时间，已轮换的历史数据可能无法恢复。
- GGCB 按月份标题和日期格共同确认翻月结果。重试后成功加载月份会记录 `MONTH_RECOVERED`。连续打开页面遇到 `NETWORK_DNS` 时，等待时间依次为 1、2、4、8、16、30 分钟，之后每 30 分钟尝试一次。网站原有的更长等待时间仍有效。
- Tower Hamlets 停在 “Before you begin” 时，若自动登录无法完成，请在专用窗口完成登录。空闲一分钟后程序检查登录状态，等待期间不会重复提交账号或循环扫描登录页。
- PlayFootball 完成人工验证后，请停在对应场地的日历。只看到登录成功提示或仍在加载时，程序继续等待。普通浏览器验证仍需要关闭专用窗口。
- 开启飞书管理员通知后，同一未恢复故障在上次通知成功 24 小时后再次提醒。停机多天不会补发多条。不同管理员分别保留回执，当轮已确认成功的收件人不会因其他人发送失败而收到重复消息。送达不确定且已过安全重试期限时仍须人工核对。

```sh
tail -n 100 .local/logs/runtime-*.jsonl
tail -n 100 .local/logs/desktop-session.log
```
