// The helper's look at its application (check-shield.mm `inspect`): what one check read, read once,
// judged from those very values and said with them. Kept apart from the reading so a fixture with no
// AppKit judges the same values the helper does (apps/desktop/native/shield-application.test.m,
// scripts/native-build.test.mjs).
#import <AppKit/AppKit.h>
#include <stdbool.h>
#include <string.h>
#include <unistd.h>
#import "../../native/shield-backstop.h"

// One check's reading of the application.
typedef struct {
  bool app;      // NSApp is there
  bool windows;  // its window list is there
  bool active;   // NSApp.active
  long policy;   // NSApp's activation policy
  long process;  // LaunchServices' activation policy of this process (NSRunningApplication), -1 without one
} ShieldApplicationReading;

// A refusal of the helper's shield, said as every native one is (shield-backstop.h `shield_refuse`).
__attribute__((noreturn)) static void shield_helper_refuse(const char *why, const char *more) {
  char prefix[64], line[SHIELD_REFUSAL_LINE];
  snprintf(prefix, sizeof prefix, "helper shield violation pid %d: ", getpid());
  shield_refusal_line(line, sizeof line, prefix, why, more);
  shield_refuse(line);
}

// At arming, LaunchServices may not have the policy yet; that the process is known to it still counts.
static bool shield_armed_stage(const char *stage) {
  return strncmp(stage, "armed [", 7) == 0;
}

// The policy readings that differed at a check, kept until the next periodic sample says whether
// they stay; and how many episodes this process has had (`episodes`), for the cap. An episode is a
// doubt opened: the checks that differ while it is open are the same episode, until a sample decides.
typedef struct {
  bool pending;
  int episodes;     // doubts opened in this process's life, never reset
  long policy;      // the last one said: NSApp's policy
  long process;     // LaunchServices' policy of the process, -1 without one
  long fresh;       // what LaunchServices said when asked again by pid, -1 without an answer
  char stage[48];
} ShieldProcessDoubt;

// The helper's periodic look (check-shield.ts), the one that decides a doubt.
static const char *const SHIELD_SAMPLE_STAGE = "activation policy sample";

// The episode that is refused whatever comes between: at most two are said in a process's life.
enum { SHIELD_PROCESS_EPISODES_REFUSED = 3 };

static const char *const SHIELD_APPLICATION_REASON = "application unavailable, active, or policy differs from Prohibited";

// The application as the shield wants it, or a refusal whose line says what was judged.
//
// Refused at once, since none of it comes from LaunchServices: NSApp or its window list missing, and
// NSApp active (the activation observers, every window's flags and level and the backstop's hooks are
// elsewhere, and immediate too).
//
// The two policy readings, NSApp's and the process's as NSRunningApplication has it, both follow the
// process's type as LaunchServices keeps it. While another app starts on the Mac, both can read for an
// instant the type the bundle declares (0 for the Electron.app of node_modules, which declares no
// LSUIElement; 1 for the packaged helper, which does), and LaunchServices asked again by pid does not
// answer. So when either differs from Prohibited (or the process is missing), LaunchServices is asked
// again (`fresh`):
// - answering with another policy than Prohibited: a real change of the process's type, refused at once.
//   At arming the process's policy and its fresh answer are not judged (LaunchServices may not have the
//   policy yet): there only NSApp's policy differing, and confirmed, is a real change;
// - otherwise: a doubt, said in a line («process reading differed once», counted by the audit's
//   evidence), refused when the next periodic sample differs too, the line saying both readings. A
//   check at a stage never decides a doubt, whatever it reads: the sample after it does; checks that
//   differ while it is open (the three stages of one window's making) are the same episode. And the
//   tolerance is not endless: the third episode in the process's life is refused, so a reading that
//   comes and goes, or differs only while windows are made, is refused too.
static void shield_judge_application(const char *stage, ShieldApplicationReading now, long (*fresh)(void), ShieldProcessDoubt *doubt) {
  if (!now.app || !now.windows || now.active) {
    char more[200];
    snprintf(more, sizeof more, " [stage=%.40s app=%d windows=%d active=%d policy=%ld process-policy=%ld fresh-policy=%ld]", stage,
             now.app, now.windows, now.active, now.policy, now.process, fresh());
    shield_helper_refuse(SHIELD_APPLICATION_REASON, more);
  }
  bool armed = shield_armed_stage(stage);
  bool differs = now.policy != NSApplicationActivationPolicyProhibited || now.process < 0 ||
                 (!armed && now.process != NSApplicationActivationPolicyProhibited);
  bool sample = strcmp(stage, SHIELD_SAMPLE_STAGE) == 0;
  if (!differs) {
    if (sample) doubt->pending = false;
    return;
  }
  long asked = fresh();
  // At arming only NSApp's policy may be confirmed as changed: the process's, and its fresh answer, are not
  // judged there (prohibit() has just run: NSApp's policy confirmed otherwise is a setActivationPolicy failed).
  bool confirmed = asked >= 0 && asked != NSApplicationActivationPolicyProhibited;
  bool changed = confirmed && (!armed || now.policy != NSApplicationActivationPolicyProhibited);
  bool again = doubt->pending && sample;
  bool third = !doubt->pending && doubt->episodes + 1 >= SHIELD_PROCESS_EPISODES_REFUSED;
  if (changed || again || third) {
    char more[400], before[160] = "";
    if (!changed)
      snprintf(before, sizeof before, "; %s: stage=%.40s policy=%ld process-policy=%ld fresh-policy=%ld",
               again ? "before" : "episode 3 in this process, before", doubt->stage, doubt->policy, doubt->process, doubt->fresh);
    snprintf(more, sizeof more, " [stage=%.40s app=%d windows=%d active=%d policy=%ld process-policy=%ld fresh-policy=%ld%s]", stage,
             now.app, now.windows, now.active, now.policy, now.process, asked, before);
    shield_helper_refuse(SHIELD_APPLICATION_REASON, more);
  }
  // The same episode while a doubt is open: nothing more said, the sample decides.
  if (doubt->pending) return;
  doubt->pending = true;
  doubt->episodes += 1;
  doubt->policy = now.policy;
  doubt->process = now.process;
  doubt->fresh = asked;
  snprintf(doubt->stage, sizeof doubt->stage, "%s", stage);
  fprintf(stderr, "helper shield pid %d: process reading differed once: policy=%ld process-policy=%ld fresh-policy=%ld stage=%.40s\n",
          getpid(), now.policy, now.process, asked, stage);
}
