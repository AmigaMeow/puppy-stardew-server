#!/bin/bash
# =============================================================================
# Puppy Stardew Server - Backup Script
# 小狗星谷服务器 - 备份脚本
# =============================================================================
# This script backs up your Stardew Valley save files.
# 此脚本备份您的星露谷物语存档文件。
#
# Usage / 用法:
#   ./backup.sh            When the server container is running and its Supervisor is on
#                          (SUPERVISOR_ENABLED, default true), ask the Supervisor for a backup
#                          (cli.js backup-now; it goes to data/backups/hostguard/manual/).
#                          Otherwise the old behaviour below.
#                          服务器容器在运行、而且 Supervisor 开着（SUPERVISOR_ENABLED，默认 true）时，
#                          让 Supervisor 做备份（cli.js backup-now，放在 data/backups/hostguard/manual/）；
#                          否则按下面原来的做法。
#   ./backup.sh --legacy   Always the old behaviour: tar data/saves into ./backups/, keep the last 7.
#                          一直用原来的做法：把 data/saves 打包到 ./backups/，保留最近 7 份。
# =============================================================================

set -e

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'
BOLD='\033[1m'

# Configuration
SAVES_DIR="./data/saves"
BACKUP_DIR="./backups"
MAX_BACKUPS=7  # Keep last 7 backups
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="stardew-backup-$TIMESTAMP.tar.gz"

# =============================================================================
# Helper Functions
# =============================================================================

print_header() {
    echo ""
    echo -e "${CYAN}${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${CYAN}${BOLD}  💾 Puppy Stardew Server - Backup${NC}"
    echo -e "${CYAN}${BOLD}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo ""
}

print_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

print_error() {
    echo -e "${RED}❌ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠️  $1${NC}"
}

print_info() {
    echo -e "${BLUE}ℹ️  $1${NC}"
}

# =============================================================================
# Main Functions
# =============================================================================

check_saves_dir() {
    if [ ! -d "$SAVES_DIR" ]; then
        print_error "Saves directory not found: $SAVES_DIR"
        echo ""
        echo "Make sure you're running this script from the puppy-stardew-server directory."
        exit 1
    fi

    # Check if saves directory is empty
    if [ -z "$(ls -A $SAVES_DIR 2>/dev/null)" ]; then
        print_warning "Saves directory is empty!"
        echo ""
        echo "No save files found. Have you created a save yet?"
        exit 1
    fi
}

create_backup() {
    # Create backup directory
    mkdir -p "$BACKUP_DIR"

    print_info "Creating backup: $BACKUP_FILE"

    # Create compressed archive
    tar -czf "$BACKUP_DIR/$BACKUP_FILE" -C data saves

    # Get backup size
    backup_size=$(du -h "$BACKUP_DIR/$BACKUP_FILE" | cut -f1)

    print_success "Backup created: $BACKUP_FILE ($backup_size)"
}

cleanup_old_backups() {
    # Count existing backups
    backup_count=$(ls -1 "$BACKUP_DIR"/stardew-backup-*.tar.gz 2>/dev/null | wc -l)

    if [ "$backup_count" -gt "$MAX_BACKUPS" ]; then
        print_info "Cleaning up old backups (keeping last $MAX_BACKUPS)..."

        # Remove oldest backups
        ls -t "$BACKUP_DIR"/stardew-backup-*.tar.gz | tail -n +$((MAX_BACKUPS + 1)) | xargs rm -f

        print_success "Old backups removed"
    fi
}

list_backups() {
    echo ""
    echo -e "${BOLD}Available backups:${NC}"
    echo ""

    if [ ! -d "$BACKUP_DIR" ] || [ -z "$(ls -A $BACKUP_DIR 2>/dev/null)" ]; then
        print_info "No backups found yet."
        return
    fi

    # List backups with details
    ls -lth "$BACKUP_DIR"/stardew-backup-*.tar.gz | awk '{
        size = $5
        date = $6 " " $7 " " $8
        file = $9
        gsub(/.*\//, "", file)
        printf "  📦 %-40s %8s  %s\n", file, size, date
    }'

    echo ""
    total_size=$(du -sh "$BACKUP_DIR" 2>/dev/null | cut -f1)
    echo -e "${BLUE}Total backup size: $total_size${NC}"
}

show_restore_instructions() {
    echo ""
    echo -e "${BOLD}To restore a backup:${NC}"
    echo ""
    echo "1. Stop the server:"
    echo "   ${CYAN}docker compose down${NC}"
    echo ""
    echo "2. Backup current saves (just in case):"
    echo "   ${CYAN}mv data/saves data/saves.old${NC}"
    echo ""
    echo "3. Extract backup:"
    echo "   ${CYAN}tar -xzf backups/BACKUP_FILE_NAME -C data${NC}"
    echo ""
    echo "4. Start the server:"
    echo "   ${CYAN}docker compose up -d${NC}"
    echo ""
}

# =============================================================================
# Supervisor backup (spec §8.5: keep this entry, let it call the Supervisor)
# 交给 Supervisor 做备份（规格 §8.5：保留这个入口，内部转调 Supervisor）
# =============================================================================

SERVER_CONTAINER="puppy-stardew"     # container_name of the stardew-server service
SERVER_SERVICE="stardew-server"
SUPERVISOR_CLI="/home/steam/supervisor/cli.js"
PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"

compose_cmd() {
    if docker compose version >/dev/null 2>&1; then
        docker compose -f "$PROJECT_DIR/docker-compose.yml" "$@"
    else
        docker-compose -f "$PROJECT_DIR/docker-compose.yml" "$@"
    fi
}

# True when the server container runs and its Supervisor is switched on.
supervisor_available() {
    command -v docker >/dev/null 2>&1 || return 1
    [ -f "$PROJECT_DIR/docker-compose.yml" ] || return 1
    docker ps -q -f "name=^${SERVER_CONTAINER}\$" -f "status=running" 2>/dev/null | grep -q . || return 1
    local enabled
    enabled="$(compose_cmd exec -T "$SERVER_SERVICE" sh -c 'printf "%s" "${SUPERVISOR_ENABLED:-true}"; [ -f '"$SUPERVISOR_CLI"' ] || printf " missing"' 2>/dev/null)" || return 1
    case "$enabled" in
        *missing) return 1 ;;
    esac
    case "$(printf '%s' "$enabled" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" in
        0|false|no|off) return 1 ;;
    esac
    return 0
}

supervisor_backup() {
    print_info "服务器在运行，Supervisor 已开启：让 Supervisor 备份当前存档 / Server running with the Supervisor on: asking it for a backup"
    local out rc id
    # -u steam: if the Supervisor is not answering, cli.js makes the backup itself; as steam the
    # file belongs to the same user as every other backup.
    # (set -e is on: keep a failure from ending the script before it is reported)
    rc=0
    out="$(compose_cmd exec -T -u steam "$SERVER_SERVICE" node "$SUPERVISOR_CLI" backup-now 2>&1)" || rc=$?
    id="$(printf '%s\n' "$out" | sed -n 's/.*"id": *"\([^"]*\)".*/\1/p' | head -n 1)"
    if [ "$rc" -ne 0 ] || [ -z "$id" ]; then
        print_error "Supervisor 备份失败 / Supervisor backup failed (exit $rc):"
        printf '%s\n' "$out" | tail -n 20
        echo ""
        echo "原来的做法（在宿主机上打包 data/saves）仍然可以用 / The old host-side backup still works:"
        echo "   ./backup.sh --legacy"
        exit 1
    fi
    print_success "备份完成 / Backup created: data/backups/hostguard/$id"
    echo ""
    echo "  容器内 / in the container: /home/steam/.local/share/puppy-stardew/backups/hostguard/$id"
    echo "  只备份当前存档（面板“房主状态”→“HostGuard 备份”里能看到和恢复）；要把整个 data/saves 打包到 ./backups/，用 ./backup.sh --legacy"
    echo "  Only the current save is backed up (listed and restorable on the panel, HostGuard backups);"
    echo "  to tar the whole data/saves into ./backups/ use ./backup.sh --legacy"
    echo ""
    echo -e "${GREEN}${BOLD}✨ Backup complete!${NC}"
    echo ""
}

# =============================================================================
# Main Script
# =============================================================================

main() {
    print_header

    # Check if saves exist
    check_saves_dir

    # Create backup
    create_backup

    # Clean up old backups
    cleanup_old_backups

    # List all backups
    list_backups

    # Show restore instructions
    show_restore_instructions

    echo -e "${GREEN}${BOLD}✨ Backup complete!${NC}"
    echo ""
}

# Run main function
LEGACY=false
for arg in "$@"; do
    case "$arg" in
        --legacy) LEGACY=true ;;
        -h|--help)
            awk 'NR > 1 && !/^#/ {exit} NR > 1 {print}' "$0"
            exit 0 ;;
        *)
            print_error "Unknown argument / 不认识的参数: $arg (./backup.sh --help)"
            exit 2 ;;
    esac
done

if [ "$LEGACY" != "true" ] && supervisor_available; then
    print_header
    supervisor_backup
    exit 0
fi

main
