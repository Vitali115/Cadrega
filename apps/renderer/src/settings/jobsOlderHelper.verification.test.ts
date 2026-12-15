import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ComputerSettingsPanel, JOBS_SAY } from "./ComputerSettings";
import { computersFake } from "./computersFake";
import { createComputersStore } from "./computersStore";

it("a pre-jobs helper without the field or setter explains why the control is unavailable", async () => {
  const now = new Date(2026, 10, 28).getTime();
  const old = computersFake({ now });
  const read = old.view.bind(old);
  old.view = async () => {
    const { jobsFromOthers: _missing, ...view } = await read();
    return view;
  };
  delete old.setJobsFromOthers;
  const store = createComputersStore(old);
  await store.load();
  const html = renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now }));
  expect({ title: html.includes(JOBS_SAY.title), explanation: html.includes(JOBS_SAY.older) })
    .toEqual({ title: true, explanation: true });
});

it.each([
  { label: "setter only", field: undefined, setter: true, checked: "off" },
  { label: "read-only field reporting on", field: true, setter: false, checked: "auto" },
])("a partial helper ($label) disables the two-state jobs control and preserves a known state", async ({ field, setter, checked }) => {
  const now = new Date(2026, 10, 28, 12).getTime();
  const helper = computersFake({ now });
  const read = helper.view.bind(helper);
  helper.view = async () => ({ ...(await read()), jobsFromOthers: field });
  if (setter) helper.setJobsFromOthers = async () => { throw new Error("disabled control wrote a value"); };
  else delete helper.setJobsFromOthers;
  const store = createComputersStore(helper);
  await store.load();
  const html = renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now }));
  expect(html).toContain(JOBS_SAY.older);
  for (const id of ["off", "auto"]) {
    const btn = html.match(new RegExp(`<button\\b[^>]*data-jobs-option="${id}"[^>]*>`))?.[0];
    expect(btn).toBeTruthy();
    expect(btn).toContain('role="radio"');
    expect(btn).toMatch(/\bdisabled(?:=""|\s|>)/);
    expect(btn).toContain(`aria-checked="${id === checked}"`);
  }
});
