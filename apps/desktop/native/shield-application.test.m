// The helper's judgement of its application's readings (shield-application.h) with no AppKit
// started: each scenario is a sequence of readings, as the helper's checks would make them, and
// what LaunchServices would say when asked again (`fresh`). Driven by scripts/native-build.test.mjs.
#import "shield-application.h"

static long fresh_policy = NSApplicationActivationPolicyProhibited;
static long fresh(void) { return fresh_policy; }

static ShieldApplicationReading fine(void) {
  ShieldApplicationReading reading = {.app = true, .windows = true, .active = false,
                                      .policy = NSApplicationActivationPolicyProhibited,
                                      .process = NSApplicationActivationPolicyProhibited};
  return reading;
}

static const char *const SAMPLE = "activation policy sample";

// The helper's own doubt, as check-shield.mm keeps it across its checks.
static ShieldProcessDoubt doubt;

static void judge(const char *stage, ShieldApplicationReading reading) {
  shield_judge_application(stage, reading, fresh, &doubt);
}

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  // What it prints before a refusal is there even though a refusal ends it with _exit.
  setvbuf(stdout, NULL, _IONBF, 0);
  const char *scenario = argv[1];
  ShieldApplicationReading reading = fine(), missing = fine(), regular = fine(), declared = fine();
  missing.process = -1;
  regular.process = NSApplicationActivationPolicyRegular;
  // What both readings gave on 2026-11-21 while another app started: the type the bundle declares
  // (0 for the Electron.app of node_modules), and no answer when LaunchServices is asked again.
  declared.policy = NSApplicationActivationPolicyRegular;
  declared.process = NSApplicationActivationPolicyRegular;
  if (!strcmp(scenario, "fine")) {
    judge(SAMPLE, reading);
    judge("window created", reading);
  } else if (!strcmp(scenario, "declared-once")) {
    // Both policies at the declared type, LaunchServices not answering: a line, no refusal.
    fresh_policy = -1;
    judge(SAMPLE, declared);
    fresh_policy = NSApplicationActivationPolicyProhibited;
    judge(SAMPLE, reading);
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "declared-twice")) {
    // The same at the next sample: refused, with both readings.
    fresh_policy = -1;
    judge(SAMPLE, declared);
    judge(SAMPLE, declared);
  } else if (!strcmp(scenario, "declared-answered")) {
    // LaunchServices asked again answers with the same other type: a real change, refused at once.
    fresh_policy = NSApplicationActivationPolicyRegular;
    judge(SAMPLE, declared);
  } else if (!strcmp(scenario, "accessory-answered")) {
    // A process made an accessory (TransformProcessType to UIElement): every reading says 1.
    declared.policy = declared.process = fresh_policy = NSApplicationActivationPolicyAccessory;
    judge("window created", declared);
  } else if (!strcmp(scenario, "process-answered")) {
    // Only the process's reading differs, and LaunchServices confirms it: refused at once.
    fresh_policy = NSApplicationActivationPolicyRegular;
    judge(SAMPLE, regular);
  } else if (!strcmp(scenario, "missing-unanswered")) {
    // No process and no answer: a doubt, cleared by the sample after it.
    fresh_policy = -1;
    judge(SAMPLE, missing);
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "differed-once")) {
    // LaunchServices without the process for an instant, answering Prohibited by pid: a line.
    judge(SAMPLE, missing);
    judge(SAMPLE, reading);
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "differed-twice")) {
    fresh_policy = -1;
    judge(SAMPLE, regular);
    judge(SAMPLE, regular);
  } else if (!strcmp(scenario, "differed-at-stage")) {
    // Differing at a stage: the next stage does not decide; the sample after it refuses.
    judge("window created", missing);
    judge("before ordering window", missing);
    printf("between\n");
    judge(SAMPLE, missing);
  } else if (!strcmp(scenario, "stage-does-not-clear")) {
    // A stage that reads it in order does not end the doubt either: the sample decides.
    judge("window created", missing);
    judge("window ordered", reading);
    printf("between\n");
    judge(SAMPLE, regular);
  } else if (!strcmp(scenario, "differed-again-later")) {
    // Not two checks in a row: two lines, no refusal.
    judge(SAMPLE, missing);
    judge(SAMPLE, reading);
    judge(SAMPLE, regular);
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "alternate")) {
    // Differing at every other sample: the third difference in the process is refused.
    for (int i = 0; i < 1000; i++) {
      judge(SAMPLE, i % 2 ? reading : declared);
      printf("checked %d\n", i + 1);
    }
  } else if (!strcmp(scenario, "stages-in-a-row")) {
    // Differing at stage after stage with no sample between: one episode, decided by the sample.
    for (int i = 0; i < 100; i++) judge("window created", regular);
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "stages-with-samples")) {
    // Differing only at stages, a sample in order between each: the third episode is refused.
    for (int i = 0; i < 100; i++) {
      judge("window created", regular);
      printf("checked %d\n", i + 1);
      judge(SAMPLE, reading);
    }
  } else if (!strcmp(scenario, "burst")) {
    // One wrong instant over the three stage checks of one window's making: one episode, one line.
    fresh_policy = -1;
    judge("window created", declared);
    judge("before ordering window", declared);
    judge("window ordered", declared);
    fresh_policy = NSApplicationActivationPolicyProhibited;
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "active")) {
    reading.active = true;
    judge(SAMPLE, reading);
  } else if (!strcmp(scenario, "active-at-stage")) {
    reading.active = true;
    judge("window ordered", reading);
  } else if (!strcmp(scenario, "active-in-doubt")) {
    // NSApp active never waits, not even while a policy reading is in doubt.
    fresh_policy = -1;
    judge(SAMPLE, declared);
    reading.active = true;
    judge("window created", reading);
  } else if (!strcmp(scenario, "armed")) {
    // At arming LaunchServices may not have the policy yet: not judged; its knowing the process is.
    judge("armed [cadrega-shield-test]", regular);
  } else if (!strcmp(scenario, "armed-missing-answered")) {
    // At arming only the presence counts: no process, LaunchServices answering 0 by pid, is a doubt.
    // The sample after it decides: the same answer then is a real change.
    fresh_policy = NSApplicationActivationPolicyRegular;
    judge("armed [cadrega-shield-test]", missing);
    printf("armed\n");
    judge(SAMPLE, declared);
  } else if (!strcmp(scenario, "armed-nsapp")) {
    // At arming NSApp's policy confirmed by LaunchServices is still a real change: prohibit() has just run.
    reading.policy = NSApplicationActivationPolicyRegular;
    fresh_policy = NSApplicationActivationPolicyRegular;
    judge("armed [cadrega-shield-test]", reading);
  } else if (!strcmp(scenario, "armed-missing")) {
    judge("armed [cadrega-shield-test]", missing);
    judge("ready", missing);
    judge(SAMPLE, reading);
  } else {
    return 2;
  }
  printf("passed\n");
  return 0;
}
