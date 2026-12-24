# =============================================================================
# frps configuration template for the Puppy Stardew relay VPS (relay-frp)
# 小狗星谷中继 VPS 的 frps 配置模板（relay-frp 部署形态）
#
# Pinned to frp v0.72.1. Keys checked against the upstream files of that tag:
#   [A] https://raw.githubusercontent.com/fatedier/frp/v0.72.1/conf/frps_full_example.toml
#   [B] https://raw.githubusercontent.com/fatedier/frp/v0.72.1/pkg/config/v1/server.go
#   [C] https://raw.githubusercontent.com/fatedier/frp/v0.72.1/pkg/config/load.go
#       (frps renders the file with Go text/template and .Envs, same as frpc)
#
# Not edited by hand: install-vps.sh copies it next to docker-compose.vps.yml
# and the values come from the .env file there (FRPS_BIND_ADDR,
# FRPS_BIND_PORT). The token is NEVER written here: it is read from the
# Docker secret file /run/secrets/frp_token (auth.tokenSource, [A]).
# 不要手改：install-vps.sh 会把它复制到安装目录，变量来自那里的 .env。
# 令牌不写在这里，启动时从 Docker secret 文件读取。
#
# Do not put template braces in comments: the whole file is a template.
# =============================================================================

# [A] bindAddr / bindPort: the control port frpc connects to (TCP).
# "0.0.0.0" = all IPv4 addresses; "::" = IPv6 and (on Linux, by default)
# IPv4 too. No square brackets here ([A] comment on bindAddr).
# 控制端口（TCP）。"::" 表示同时监听 IPv6（Linux 默认也包含 IPv4），这里不加方括号。
bindAddr = "{{ .Envs.FRPS_BIND_ADDR }}"
bindPort = {{ .Envs.FRPS_BIND_PORT }}

# [A] auth: token from a file, mutually exclusive with auth.token.
auth.method = "token"
auth.tokenSource.type = "file"
auth.tokenSource.file.path = "/run/secrets/frp_token"

# [A] Only accept TLS-encrypted control connections (frpc sends TLS by default).
# 只接受加密的控制连接。
transport.tls.force = true

# [A] The relay may only open the game port, and only one port per client.
# Even with a leaked token nobody can open other ports on this VPS.
# 只允许开放游戏端口 24642，每个客户端最多 1 个端口；令牌泄露也开不了别的端口。
allowPorts = [
  { single = 24642 }
]
maxPortsPerClient = 1

# [A] Must match frpc (default 1500). 必须和 frpc 一致。
udpPacketSize = 1500

# [A] Logs go to "docker logs". Level info never prints the token.
log.to = "console"
log.level = "info"
log.disablePrintColor = true

# Deliberately NOT configured, so they stay off ([B] defaults):
# webServer (dashboard), metricsServer, vhostHTTPPort, vhostHTTPSPort,
# kcpBindPort, quicBindPort, tcpmuxHTTPConnectPort, sshTunnelGateway.
# 故意不配置：面板（dashboard）、指标、HTTP 虚拟主机、KCP、QUIC 等，全部保持关闭。
