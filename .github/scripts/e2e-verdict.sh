#!/usr/bin/env bash
# Verdict of the required `Platform contracts (E2E)` check (#1019): which E2E result it needs, and the one-line summary of what ran.
# The check never reports Skipped; it passes from real results only:
#   docs-only run (CODE=false) or nothing selected (E2E=none and E2E_STORYBOOK not true) → pass, no shard was needed
#   a PR that changes the benchmark scripts (E2E_PERF=true) needs the shard: its launch check runs there, so its result is required
#   everything else (all, a spec list, base-path-only, or empty because `changes` failed → everything ran) → the shard job result must be exactly `success`
#
#   CODE=<code output> E2E=<e2e output> E2E_BASE_PATH=<output> E2E_STORYBOOK=<output> E2E_PERF=<output> SHARD_RESULT=<needs result> .github/scripts/e2e-verdict.sh
#   exit 0 = pass; prints the summary line (also appended to $GITHUB_STEP_SUMMARY)
#   .github/scripts/e2e-verdict.sh --self-test
set -u

no_shard_needed() { # <code> <e2e> <storybook> <perf>
  [ "$1" = false ] || { [ "$2" = none ] && [ "$3" != true ] && [ "$4" != true ]; }
}

summary_line() { # <code> <e2e> <base_path> <storybook> <perf>
  local code="$1" e2e="$2" base="$3" storybook="$4" perf="$5" suffix="" selection extras=""
  [ "$storybook" != true ] || extras="Storybook"
  [ "$perf" != true ] || extras="$extras${extras:+ + }benchmark launch check"
  [ -z "$extras" ] || suffix=" + $extras"
  if no_shard_needed "$code" "$e2e" "$storybook" "$perf"; then echo "E2E skipped: no affected spec"
  elif [ "$e2e" = all ] || [ -z "$e2e" ]; then echo "E2E: all$suffix"
  else
    case "$e2e" in
      none) selection="${extras:-Storybook} only" ;;
      base-path-only) selection="base-path${suffix:- only}" ;;
      *)
        selection="$e2e"
        if [ "$base" = true ]; then selection="$selection + base-path"; fi
        selection="$selection$suffix"
        ;;
    esac
    echo "E2E: $selection (selection)"
  fi
}

verdict() { # <code> <e2e> <storybook> <perf> <shard result>
  no_shard_needed "$1" "$2" "$3" "$4" || [ "$5" = success ]
}

if [ "${1:-}" = "--self-test" ]; then
  bad=0
  expect() { # <name> <want exit> <want line> <code> <e2e> <base> <shard> [storybook] [perf]
    local name="$1" want="$2" line="$3" code="$4" e2e="$5" base="$6" shard="$7" storybook="${8:-}" perf="${9:-}" got out
    verdict "$code" "$e2e" "$storybook" "$perf" "$shard"; got=$?
    out="$(summary_line "$code" "$e2e" "$base" "$storybook" "$perf")"
    if [ "$got" -eq "$want" ] && [ "$out" = "$line" ]; then echo "ok   $name"; else echo "FAIL $name → exit $got '$out', want $want '$line'"; bad=1; fi
  }
  A="E2E: all"; S="E2E skipped: no affected spec"
  # name                          exit line                                         code   e2e                  base   shard
  expect "pr docs-only"           0 "$S"                                            false  none                 false  skipped
  expect "pr docs-only, shard ran" 0 "$S"                                           false  none                 false  success
  expect "pr code, all ok"        0 "$A"                                            true   all                  true   success
  expect "pr code, all fails"     1 "$A"                                            true   all                  true   failure
  expect "pr code, all cancelled" 1 "$A"                                            true   all                  true   cancelled
  expect "pr code, all skipped"   1 "$A"                                            true   all                  true   skipped
  expect "pr spec-only ok"        0 "E2E: hw-time.spec.ts (selection)"              true   hw-time.spec.ts      false  success
  expect "pr spec-only fails"     1 "E2E: hw-time.spec.ts (selection)"              true   hw-time.spec.ts      false  failure
  expect "pr spec-only skipped"   1 "E2E: hw-time.spec.ts (selection)"              true   hw-time.spec.ts      false  skipped
  expect "pr two specs + base"    0 "E2E: a.spec.ts b.spec.ts + base-path (selection)" true   "a.spec.ts b.spec.ts" true success
  expect "pr base-path-only ok"   0 "E2E: base-path only (selection)"               true   base-path-only       true   success
  expect "pr base-path-only fail" 1 "E2E: base-path only (selection)"               true   base-path-only       true   failure
  expect "pr nothing selected"    0 "$S"                                            true   none                 false  skipped
  expect "push with baseline ok"  0 "E2E: eqv.spec.ts (selection)"                  true   eqv.spec.ts          false  success
  expect "push without baseline"  0 "$A"                                            true   all                  true   success
  expect "push without baseline, red" 1 "$A"                                        true   all                  true   failure
  expect "dispatch full=true"     0 "$A"                                            true   all                  true   success
  expect "dispatch full=true red" 1 "$A"                                            true   all                  true   failure
  expect "dispatch full=false"    0 "$A"                                            true   all                  true   success
  expect "changes failed, shard ok"      0 "$A"                                     ""     ""                   ""     success
  expect "changes failed, shard red"     1 "$A"                                     ""     ""                   ""     failure
  expect "changes failed, shard skipped" 1 "$A"                                     ""     ""                   ""     skipped
  expect "changes failed, shard cancelled" 1 "$A"                                   ""     ""                   ""     cancelled
  expect "e2e output lost only"   1 "$A"                                            true   ""                   ""     skipped
  expect "pr Storybook-only ok"   0 "E2E: Storybook only (selection)"                true   none                 false  success true
  expect "pr Storybook-only fails" 1 "E2E: Storybook only (selection)"               true   none                 false  failure true
  expect "pr Storybook-only skipped" 1 "E2E: Storybook only (selection)"             true   none                 false  skipped true
  expect "pr base-path and Storybook" 0 "E2E: base-path + Storybook (selection)"     true   base-path-only       true   success true
  expect "pr specs, base-path and Storybook" 1 "E2E: a.spec.ts + base-path + Storybook (selection)" true a.spec.ts true failure true
  expect "push with Storybook"    0 "E2E: all + Storybook"                           true   all                  true   success true
  expect "docs-only overrides Storybook" 0 "$S"                                     false  none                 false  skipped true
  # #4443: the benchmark launch check runs on the shard a benchmark-script PR selects; its result is required.
  expect "pr benchmark-launch-only ok"      0 "E2E: benchmark launch check only (selection)"    true   none                 false  success   ""   true
  expect "pr benchmark-launch-only fails"   1 "E2E: benchmark launch check only (selection)"    true   none                 false  failure   ""   true
  expect "pr benchmark-launch-only skipped" 1 "E2E: benchmark launch check only (selection)"    true   none                 false  skipped   ""   true
  expect "pr Storybook and benchmark launch" 0 "E2E: Storybook + benchmark launch check only (selection)" true none false success true true
  expect "pr specs and benchmark launch"    1 "E2E: a.spec.ts + benchmark launch check (selection)" true a.spec.ts false failure "" true
  expect "docs-only overrides benchmark launch" 0 "$S"                                 false  none                 false  skipped ""   true
  [ "$bad" -eq 0 ] && echo "e2e-verdict self-test passed"
  exit "$bad"
fi

code="${CODE:-}"; e2e="${E2E:-}"; base="${E2E_BASE_PATH:-}"; storybook="${E2E_STORYBOOK:-}"; perf="${E2E_PERF:-}"; shard="${SHARD_RESULT:-}"
line="$(summary_line "$code" "$e2e" "$base" "$storybook" "$perf")"
echo "$line (code=${code:-<empty>} e2e=${e2e:-<empty>} storybook=${storybook:-<empty>} perf=${perf:-<empty>} shards=${shard:-<empty>})"
[ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$line" >> "$GITHUB_STEP_SUMMARY"
verdict "$code" "$e2e" "$storybook" "$perf" "$shard"
