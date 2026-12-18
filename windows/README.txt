Pitch Reserve · Windows x64

需要 Windows 10/11 x64、.NET Framework 4.8 和 Microsoft Edge。已内置 Node.js，无需 npm、管理员权限或安装服务。

1. 从项目的 GitHub Releases 下载 ZIP 和 SHA256SUMS.txt。用 PowerShell 的 Get-FileHash 检查 ZIP 的 SHA-256。
2. 完整解压到自己的空文件夹，保留 app 文件夹。不要直接在压缩包内运行。
3. 双击 PitchReserve.exe。首次检查浏览器需要一点时间，控制台就绪后会用默认浏览器打开。
4. 关闭网页后监测仍在运行。再次双击启动器或双击托盘图标可以重新打开。右键图标可打开日志目录，或选择“停止服务并退出”。
5. 更新时请先退出旧版本，再将新包解压到新的空文件夹。

启动器只监听本机，使用动态端口。请只在受信任的个人电脑上运行，本机其他程序也可能访问本机服务。
账号、会话和日志保存在 %LOCALAPPDATA%\PitchReserve。不要分享这个目录。自动锁位关闭。
如需暂停监测启动，可在程序目录运行 .\PitchReserve.exe --paused。此选项不会更改已配置的通知开关。
启动器没有代码签名。如有系统安全提示，请核对来源和校验值，不要关闭安全防护。
