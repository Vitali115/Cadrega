/**
 * The new-chat page's choice "Lavora senza progetto": the chat that its first
 * message starts goes to Recents, in a folder the core makes for it
 * (packages/core/src/chat-workspace.ts). Not a path: never sent as a cwd.
 */
export const NO_PROJECT = "cadrega:no-project";
export const isNoProject = (directory: string) => directory === NO_PROJECT;
/** The folder to read Git, files or terminals from: none for the choice above. */
export const realDirectory = (directory: string) => (directory === NO_PROJECT ? "" : directory);
