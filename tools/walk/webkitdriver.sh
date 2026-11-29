#!/bin/sh
# 前の実行が途中で落ちてセッションが残っても、次の実行で置き換える
exec WebKitWebDriver --replace-on-new-session "$@"
