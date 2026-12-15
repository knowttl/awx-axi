import { relative } from "node:path";
import type { Reporter, TestModule, Vitest } from "vitest/node";

export class StrictReporter implements Reporter {
  private nameFiltered = false;

  onInit(vitest: Vitest): void {
    this.nameFiltered = vitest.config.testNamePattern !== undefined;
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    if (this.nameFiltered) return;
    const violations = strictViolations(testModules);
    if (violations.length === 0) return;
    process.exitCode = 1;
    console.error(`\nTests must not be skipped, pending or todo:\n${violations.map((line) => `  ${line}`).join("\n")}\n`);
  }
}

export function strictViolations(testModules: ReadonlyArray<TestModule>): string[] {
  return testModules.flatMap((module) => {
    const file = relative(module.project.config.root, module.moduleId);
    const tests = [...module.children.allTests()].flatMap((test) => {
      const state = test.result().state;
      const todo = test.options.mode === "todo";
      return state === "skipped" || state === "pending" || todo
        ? [`${file} > ${test.fullName}: ${todo ? "todo" : state}`]
        : [];
    });
    const suites = [...module.children.allSuites()].flatMap((suite) =>
      suite.state() === "skipped" ? [`${file} > ${suite.fullName}: skipped suite`] : [],
    );
    const whole = module.state() === "skipped" && tests.length === 0 ? [`${file}: skipped file`] : [];
    return [...whole, ...suites, ...tests];
  });
}
