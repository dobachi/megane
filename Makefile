.PHONY: help doctor setup dev build build-frontend test test-js test-rust lint lint-js lint-rust \
        format format-js format-rust format-check docgate check walk walk-ai walk-hier release clean

UNAME_S := $(shell uname -s)

# Linux (Debian/Ubuntu) で必要な apt パッケージ（Tauri v2）
APT_DEPS := libwebkit2gtk-4.1-dev build-essential curl wget file libssl-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev pkg-config

help:
	@echo "Megane (眼鏡) - AI と一緒にコードを読むための軽量ワークベンチ"
	@echo ""
	@echo "  make doctor       開発環境の前提条件をチェック"
	@echo "  make setup        依存関係をインストール"
	@echo "  make dev          開発モード起動"
	@echo "  make build        プロダクションビルド"
	@echo "  make test         全テスト（JS + Rust）"
	@echo "  make lint         全 lint（ESLint + Clippy）"
	@echo "  make format       全フォーマット"
	@echo "  make docgate      設計文書のゲート（出口判定つき）と検出器のテスト"
	@echo "  make check        format-check + lint + test + フロントのビルド + docgate"
	@echo "  make walk         ウォークスルーを自動で歩く（Linux。PROJECT=開くプロジェクト。docs/WALKTHROUGH-AUTO.md）"
	@echo "  make walk-ai      AI を使うシナリオ（S-6〜S-9）を自動で歩く（OpenRouter に送信・費用あり）"
	@echo "  make walk-hier    型階層（S-3）を、同梱の継承の多い題材（Python・Java）で歩く"

doctor:
	@missing=0; \
	if command -v node >/dev/null 2>&1; then echo "  ✓ node $$(node --version)"; else echo "  ✗ node が見つかりません"; missing=1; fi; \
	if command -v npm >/dev/null 2>&1; then echo "  ✓ npm $$(npm --version)"; else echo "  ✗ npm が見つかりません"; missing=1; fi; \
	if command -v cargo >/dev/null 2>&1; then echo "  ✓ cargo $$(cargo --version | awk '{print $$2}')"; else echo "  ✗ cargo (Rust) が見つかりません"; missing=1; fi; \
	if [ "$(UNAME_S)" = "Linux" ] && command -v dpkg >/dev/null 2>&1; then \
		missing_pkgs=""; for pkg in $(APT_DEPS); do dpkg -s "$$pkg" >/dev/null 2>&1 || missing_pkgs="$$missing_pkgs $$pkg"; done; \
		if [ -n "$$missing_pkgs" ]; then echo "  ✗ 不足 apt パッケージ:$$missing_pkgs"; missing=1; else echo "  ✓ apt パッケージは揃っています"; fi; \
	fi; \
	if [ $$missing -ne 0 ]; then echo "✗ 前提条件が不足しています"; exit 1; fi; \
	echo "✓ 環境チェック OK"

setup: doctor
	npm install
	npm run build:frontend
	cd src-tauri && cargo build --workspace

dev:
	npm run build:frontend
	npx tauri dev

build:
	npm run build:frontend
	npx tauri build

build-frontend:
	npm run build:frontend

test: test-js test-rust

test-js:
	npx vitest run

test-rust:
	cd src-tauri && cargo test --workspace

lint: lint-js lint-rust

lint-js:
	npx eslint src/js/

lint-rust:
	cd src-tauri && cargo clippy --workspace -- -D warnings

format: format-js format-rust

format-js:
	npx prettier --write 'src/**/*.{js,css,html}'

format-rust:
	cd src-tauri && cargo fmt --all

format-check:
	npx prettier --check 'src/**/*.{js,css,html}'
	cd src-tauri && cargo fmt --all -- --check

docgate:
	tools/docgate/gate.sh --final docs
	tools/docgate/test_docgate.sh > /dev/null && echo "docgate のテスト OK"

check: format-check lint test build-frontend docgate

# 自動ウォークスルー（Linux のみ）。プロジェクトのコピーと隔離したホームで歩き、止めて結果を残す。
# 作業場所は消さない（結果を読んでから手で消す）
PROJECT ?= ../tana
walk:
	npm run build:frontend
	cd src-tauri && cargo build --release -p megane
	@W=$$(tools/walk/env.sh up "$(PROJECT)") || exit 1; \
	node tools/walk/walk.mjs "$$W"; r=$$?; \
	tools/walk/env.sh stop "$$W"; \
	echo "結果: $$W/report.md（スクリーンショットは $$W/shots/）"; \
	exit $$r

# AI を使うシナリオ（S-6〜S-9）。OpenRouter に送信し、費用がかかる（上限は OpenRouter 側で掛ける）。
# キーは環境変数 OPENROUTER_API_KEY、無ければ ~/.config/megane/openrouter_key から読む（表示しない）
walk-ai:
	npm run build:frontend
	cd src-tauri && cargo build --release -p megane
	@key="$${OPENROUTER_API_KEY:-$$(cat "$$HOME/.config/megane/openrouter_key" 2>/dev/null)}"; \
	if [ -z "$$key" ]; then echo "✗ OpenRouter のキーが無い（OPENROUTER_API_KEY か ~/.config/megane/openrouter_key）"; exit 1; fi; \
	W=$$(OPENROUTER_API_KEY="$$key" tools/walk/env.sh up "$(PROJECT)") || exit 1; \
	unset key; \
	node tools/walk/walk.mjs "$$W" --ai; r=$$?; \
	tools/walk/env.sh stop "$$W"; \
	echo "結果: $$W/report.md（スクリーンショットは $$W/shots/）"; \
	exit $$r

# 型階層（S-3）を、同梱の継承の多い題材で歩く。tana は継承が少なく、空の場合しか確かめられないため
walk-hier:
	npm run build:frontend
	cd src-tauri && cargo build --release -p megane
	@W=$$(tools/walk/env.sh up tools/walk/fixture-oop) || exit 1; \
	node tools/walk/walk.mjs "$$W" --hier; r=$$?; \
	tools/walk/env.sh stop "$$W"; \
	echo "結果: $$W/report.md（スクリーンショットは $$W/shots/）"; \
	exit $$r

# リリース。版は package.json / Cargo.toml / tauri.conf.json の3か所にあるので、必ずここから上げる。
# どこかで失敗したら以降は実行しない
release:
	@ver="$(VERSION)"; \
	if [ -z "$$ver" ]; then echo "✗ 版を指定する（make release VERSION=0.1.0）"; exit 1; fi; \
	if [ -n "$$(git status --porcelain)" ]; then echo "✗ コミットしていない変更がある"; exit 1; fi; \
	echo "==> 検査: make check" && \
	$(MAKE) check && \
	echo "==> 版を v$$ver に" && \
	sed -i "s/\"version\": \".*\"/\"version\": \"$$ver\"/" src-tauri/tauri.conf.json && \
	sed -i "0,/^version = \".*\"/s//version = \"$$ver\"/" src-tauri/Cargo.toml && \
	sed -i "0,/\"version\": \".*\"/s//\"version\": \"$$ver\"/" package.json && \
	npm install --package-lock-only --silent && \
	(cd src-tauri && cargo check --quiet) && \
	git add src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock package.json package-lock.json && \
	git commit -m "release: v$$ver" && \
	git push && \
	git tag "v$$ver" && \
	git push origin "v$$ver" && \
	echo "==> v$$ver のタグを押した。CI（release.yml）が3つの OS でビルドする"

clean:
	rm -rf dist src-tauri/target
