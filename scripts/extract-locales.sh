#!/usr/bin/env bash
set -euo pipefail

WOW_DIR=""
DBC_DIR=""
LOCALES=""
OUT_DIR=""
LIST_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --wow-dir) WOW_DIR="$2"; shift 2 ;;
    --dbc-dir) DBC_DIR="$2"; shift 2 ;;
    --locales) LOCALES="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --list) LIST_ONLY=1; shift ;;
    -h|--help)
      echo "Usage: $0 [--wow-dir <WoW-Data-Dir>] [--dbc-dir <DBC-Dir>] [--locales de,fr] [--out-dir <path>] [--list]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$WOW_DIR" && -z "$DBC_DIR" ]]; then
  echo "Error: Specify --wow-dir <path-to-WoW/Data> or --dbc-dir <path-to-DBC-folder>" >&2
  exit 1
fi

TMP_DBC=""
cleanup() {
  if [[ -n "$TMP_DBC" && -d "$TMP_DBC" ]]; then
    rm -rf "$TMP_DBC"
  fi
}
trap cleanup EXIT

if [[ -n "$WOW_DIR" ]]; then
  DATA_DIR="$WOW_DIR"
  [[ -d "$WOW_DIR/Data" ]] && DATA_DIR="$WOW_DIR/Data"
  if [[ ! -d "$DATA_DIR" ]]; then
    echo "Error: WoW Data directory not found: $DATA_DIR" >&2
    exit 1
  fi

  AVAILABLE=()
  for d in "$DATA_DIR"/*; do
    [[ -d "$d" ]] || continue
    base=$(basename "$d" | tr '[:upper:]' '[:lower:]')
    case "$base" in
      enus|engb|dede|frfr|eses|esmx|ruru|kokr|zhcn|zhtw)
        if find "$d" -maxdepth 1 -iname "*.mpq" | grep -q .; then
          AVAILABLE+=("$base")
        fi
        ;;
    esac
  done

  echo "Detected WoW MPQ locales: ${AVAILABLE[*]:-none}"
  [[ "$LIST_ONLY" -eq 1 ]] && exit 0

  if command -v MPQExtractor >/dev/null 2>&1; then
    TMP_DBC=$(mktemp -d)
    for loc in "${AVAILABLE[@]}"; do
      if [[ -n "$LOCALES" ]]; then
        short="${loc:0:2}"
        [[ ",$LOCALES," != *",$loc,"* && ",$LOCALES," != *",$short,"* ]] && continue
      fi
      LOC_SRC=$(find "$DATA_DIR" -maxdepth 1 -iname "$loc" -type d | head -n1)
      OUT_SUB="$TMP_DBC/$loc/dbfilesclient"
      mkdir -p "$OUT_SUB"
      BASE_MPQ=$(find "$LOC_SRC" -maxdepth 1 -iname "locale-*.mpq" | head -n1)
      [[ -z "$BASE_MPQ" ]] && continue
      PATCH_ARGS=()
      for p in $(find "$LOC_SRC" -maxdepth 1 \( -iname "expansion-locale-*.mpq" -o -iname "lichking-locale-*.mpq" -o -iname "patch-*.mpq" \) | sort); do
        PATCH_ARGS+=(-p "$p")
      done
      for dbc in ChrClasses.dbc ChrRaces.dbc TalentTab.dbc Achievement_Category.dbc Achievement.dbc SkillLine.dbc Spell.dbc; do
        MPQExtractor "${PATCH_ARGS[@]}" -e "DBFilesClient\\$dbc" -c -o "$OUT_SUB" "$BASE_MPQ" >/dev/null 2>&1 || true
      done
    done
    DBC_DIR="$TMP_DBC"
  elif command -v docker >/dev/null 2>&1; then
    MPQ_IMAGE=""
    if docker image inspect armory-mpq-extractor:latest >/dev/null 2>&1; then
      MPQ_IMAGE="armory-mpq-extractor:latest"
    elif docker image inspect "$MPQ_IMAGE" >/dev/null 2>&1; then
      MPQ_IMAGE="aowow-mpq-extractor:latest"
    elif [[ -f docker/mpq-extractor/Dockerfile ]]; then
      echo "Building armory-mpq-extractor:latest Docker image..."
      docker build -t armory-mpq-extractor:latest -f docker/mpq-extractor/Dockerfile docker/mpq-extractor
      MPQ_IMAGE="armory-mpq-extractor:latest"
    fi
  fi
  if [[ -n "${MPQ_IMAGE:-}" ]]; then
    TMP_DBC=$(mktemp -d)
    for loc in "${AVAILABLE[@]}"; do
      if [[ -n "$LOCALES" ]]; then
        short="${loc:0:2}"
        [[ ",$LOCALES," != *",$loc,"* && ",$LOCALES," != *",$short,"* ]] && continue
      fi
      LOC_SRC=$(find "$DATA_DIR" -maxdepth 1 -iname "$loc" -type d | head -n1)
      OUT_SUB="$TMP_DBC/$loc/dbfilesclient"
      mkdir -p "$OUT_SUB"
      BASE_MPQ=$(find "$LOC_SRC" -maxdepth 1 -iname "locale-*.mpq" -printf "%f\n" | head -n1)
      [[ -z "$BASE_MPQ" ]] && continue
      PATCH_ARGS=()
      for p in $(find "$LOC_SRC" -maxdepth 1 \( -iname "expansion-locale-*.mpq" -o -iname "lichking-locale-*.mpq" -o -iname "patch-*.mpq" \) -printf "%f\n" | sort); do
        PATCH_ARGS+=(-p "/mpq/$p")
      done
      for dbc in ChrClasses.dbc ChrRaces.dbc TalentTab.dbc Achievement_Category.dbc Achievement.dbc SkillLine.dbc Spell.dbc; do
        docker run --rm --entrypoint MPQExtractor -v "$LOC_SRC:/mpq:ro" -v "$OUT_SUB:/out" aowow-mpq-extractor:latest "${PATCH_ARGS[@]}" -e "DBFilesClient\\$dbc" -c -o /out "/mpq/$BASE_MPQ" >/dev/null 2>&1 || true
      done
    done
    DBC_DIR="$TMP_DBC"
  else
    echo "Warning: MPQExtractor not found in PATH; passing --wow-dir directly to extractlocales." >&2
  fi
fi

ARGS=()
[[ -n "$WOW_DIR" && -z "$DBC_DIR" ]] && ARGS+=(--wow-dir "$WOW_DIR")
[[ -n "$DBC_DIR" ]] && ARGS+=(--dbc-dir "$DBC_DIR")
[[ -n "$LOCALES" ]] && ARGS+=(--locales "$LOCALES")
[[ -n "$OUT_DIR" ]] && ARGS+=(--out-dir "$OUT_DIR")
[[ "$LIST_ONLY" -eq 1 ]] && ARGS+=(--list)

if command -v node >/dev/null 2>&1 && [[ -f build/tools/extractlocales.js ]]; then
  node build/tools/extractlocales.js "${ARGS[@]}"
elif docker ps --format '{{.Names}}' | grep -q '^armory$'; then
  docker exec armory npm run extractlocales -- "${ARGS[@]}"
else
  docker run --rm -v "$PWD":/work -v /tmp:/tmp -w /work armory-armory sh -c "rm -rf /node_modules /.eslintrc.json && npm run build && npm run extractlocales -- ${ARGS[*]}"
fi
