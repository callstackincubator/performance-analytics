"""Run the lab mode checks on a booted iOS simulator or pass its UDID."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SCHEME = "CallstackPerformanceAnalytics"
TESTS = SCHEME + "Tests"


def simulator():
    if len(sys.argv) > 1:
        return sys.argv[1]
    raw = subprocess.check_output(["xcrun", "simctl", "list", "devices", "booted", "--json"])
    data = json.loads(raw)
    for platform, devices in data["devices"].items():
        if "SimRuntime.iOS" in platform and devices:
            return devices[0]["udid"]
    sys.exit("Boot an iOS simulator or pass its UDID.")


def run_test(work, command, expect_flag_mismatch=False):
    result = subprocess.run(command, cwd=work / "sdk", capture_output=True, text=True)
    log = result.stdout + result.stderr
    for line in log.splitlines():
        if "XCTAssertEqual failed" in line or "** TEST" in line:
            print(line, flush=True)
    if expect_flag_mismatch and "XCTAssertEqual failed" in log:
        print("Reproduced the cached SwiftPM flag. Continuing with an explicit compiler condition.", flush=True)
        return
    if result.returncode or "Executed 1 test," not in log:
        sys.exit(log[-3000:])


def run_checks(work, udid):
    package = work / "sdk"
    package.mkdir()
    shutil.copy(REPO / "Package.swift", package)
    sources = "packages/react-native-sdk/apple/Sources"
    shutil.copytree(REPO / sources, package / sources)
    shutil.copytree(REPO / "Tests", package / "Tests")
    shutil.copy(HERE / "ReviewTests.swift", package / "Tests" / TESTS)

    build = ["xcodebuild", "test", "-scheme", SCHEME, "-destination", "platform=iOS Simulator,id=" + udid,
             "-derivedDataPath", work / "DerivedData"]
    test = "-only-testing:" + TESTS + "/LabModeTests/testCompiledInMatchesBuild"
    plain = ["env", "-u", "CALLSTACK_REGRESSION_LAB", "-u", "TEST_RUNNER_CALLSTACK_REGRESSION_LAB"]
    flagged = ["env", "CALLSTACK_REGRESSION_LAB=1", "TEST_RUNNER_CALLSTACK_REGRESSION_LAB=1"]
    print("Normal build", flush=True)
    run_test(work, plain + build + [test])
    print("Lab environment with the same build directory", flush=True)
    run_test(work, flagged + build + [test], expect_flag_mismatch=True)

    host = subprocess.Popen(["node", HERE / "host.mjs"], cwd=work)
    try:
        port_file = work / "port"
        for _ in range(100):
            if port_file.exists():
                break
            time.sleep(0.05)
        port = port_file.read_text()
        test = "-only-testing:" + TESTS + "/ReviewTests/testLabDelivery"
        flags = "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) CALLSTACK_REGRESSION_LAB"
        command = flagged + ["TEST_RUNNER_LAB_REVIEW_PORT=" + port] + build + [test, flags]
        run_test(work, command)
        status = host.wait(timeout=10)
        if status:
            sys.exit("Local host failed.")
    finally:
        if host.poll() is None:
            host.terminate()
            host.wait()


device = simulator()
with tempfile.TemporaryDirectory(prefix="lab-review-") as directory:
    work = Path(directory)
    run_checks(work, device)
