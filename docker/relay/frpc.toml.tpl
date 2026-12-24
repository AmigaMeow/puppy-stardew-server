# =============================================================================
# frpc configuration template for Puppy Stardew Server (relay-frp profile)
# 小狗星谷服务器 frpc 配置模板（relay-frp 部署形态）
#
# Pinned to frp v0.72.1. Every key below was copied from the upstream files of
# that exact tag, not from memory:
#   [A] https://raw.githubusercontent.com/fatedier/frp/v0.72.1/conf/frpc_full_example.toml
#   [B] https://raw.githubusercontent.com/fatedier/frp/v0.72.1/README.md
#       ("Using Environment Variables", "Token Source", "TLS")
#   [C] https://raw.githubusercontent.com/fatedier/frp/v0.72.1/pkg/config/v1/client.go
#       (default values in Complete())
#
# This file is NOT edited by hand and NOT rendered by a shell script: frpc
# itself renders it with Go text/template and the process environment ([B],
# pkg/config/load.go RenderWithTemplate). The container's entrypoint
# (frpc-entrypoint.sh) checks the variables first, because a missing variable
# would silently become the text "<no value>".
# 本文件由 frpc 自己用环境变量渲染（官方 README “Using Environment Variables”），
# 启动脚本 frpc-entrypoint.sh 会先检查变量，缺变量直接报错退出。
#
# The token is NEVER written here. It is read at start-up from the Docker
# secret file /run/secrets/frp_token (auth.tokenSource, [A] and [B]).
# 令牌不写在这里，启动时从 Docker secret 文件读取。
#
# Do not put template braces in comments: the whole file is a template.
# =============================================================================

# [A] serverAddr / serverPort. FRP_SERVER_ADDR = VPS public IP or domain,
# FRP_SERVER_PORT = frps bindPort (default 7000).
serverAddr = "{{ .Envs.FRP_SERVER_ADDR }}"
serverPort = {{ .Envs.FRP_SERVER_PORT }}

# [A] loginFailExit: upstream default is true (exit if the FIRST login fails).
# false = keep retrying, so a VPS that boots later than the home server does
# not leave frpc dead. After a successful login frpc always reconnects by
# itself (client/service.go keepControllerWorking, back-off 1s doubling to 20s).
loginFailExit = false

# [A] log.to = "console" -> docker logs. Level info does not print the token.
log.to = "console"
log.level = "info"
log.disablePrintColor = true

# [A] auth: token method, token loaded from a file ([B] "Token Source";
# mutually exclusive with auth.token). Leading/trailing whitespace in the file
# is trimmed by frp (pkg/config/v1/value_source.go FileSource.Resolve).
auth.method = "token"
auth.tokenSource.type = "file"
auth.tokenSource.file.path = "/run/secrets/frp_token"

# [A] transport: control connection over TCP with TLS. Upstream default since
# v0.50.0 is tls.enable = true ([B] "TLS"); stated explicitly here so that a
# future default change cannot silently turn it off. frps side sets
# transport.tls.force = true. The frps certificate is not verified by default
# (upstream default, [B]); see docs/hostguard/networking.md for the optional
# trustedCaFile hardening.
transport.protocol = "tcp"
transport.tls.enable = true

# [A] udpPacketSize must be the same on frpc and frps (default 1500).
udpPacketSize = 1500

# [A] webServer (frpc admin API) is NOT configured: no webServer.port means no
# admin listener. metricsServer.port = 0 disables the metrics listener ([A]).
metricsServer.port = 0

# [A] One UDP proxy only: local game port 24642 -> VPS public port 24642.
# The game client cannot type a port, so the public side MUST be 24642.
# FRPC_LOCAL_IP defaults to 127.0.0.1 (see docker-compose.relay.yml).
# Never add more proxies here: panel / VNC / metrics / Supervisor ports must
# not go through the relay.
# 只有这一条 UDP 映射。不要再加别的代理：面板、VNC、指标、Supervisor 端口一律不经中继。
[[proxies]]
name = "puppy-stardew-udp"
type = "udp"
localIP = "{{ .Envs.FRPC_LOCAL_IP }}"
localPort = 24642
remotePort = 24642
