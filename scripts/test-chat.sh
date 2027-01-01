#!/bin/sh
# Local providers are test doubles. Keep each Electron launch on its own.
set -eu
unset RADIAL_APP_PATH RADIAL_CLI_SOCK
case "$(uname -s)" in
  Linux)
    # Foreground mode is safe only inside the private virtual display.
    home=$(mktemp -d)
    trap 'rm -rf "$home"' EXIT
    export HOME="$home"
    set -- xvfb-run -a env RADIAL_E2E_FOREGROUND=1
    ;;
  Darwin) set -- ;; # launchApp defaults to background mode.
  *) echo "Desktop chat tests need macOS or Linux with Xvfb." >&2; exit 1 ;;
esac

node --import tsx --test --test-concurrency=1 \
  test/chatHistory.test.ts test/chatUsage.test.ts test/chatReview.test.ts test/windowsCli.test.ts test/chatWorkflow.test.ts test/nativeChat.test.ts test/interactiveChat.test.ts test/uiLibrary.test.ts

"$@" node --test --test-concurrency=1 \
  test/desktopWorkspace.e2e.mts test/projectNavigation.e2e.mts test/chatReading.e2e.mts test/quickInputChat.e2e.mts \
  test/quickInputAttachments.e2e.mts test/fluidAttachmentsQueue.e2e.mts test/fluidChat.e2e.mts \
  test/chatCapabilities.e2e.mts test/chatHandoffRecovery.e2e.mts \
  test/chatViewPreference.e2e.mts test/chatProviderViews.e2e.mts test/chatProviderPicker.e2e.mts test/chatRestore.e2e.mts \
  test/chatRecents.e2e.mts test/nativeChat.e2e.mts
