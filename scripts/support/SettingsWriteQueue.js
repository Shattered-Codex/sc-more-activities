/**
 * Runs this client's writes to the module's settings one at a time, in the
 * order they were requested. The settings window and the Activity Catalog
 * both change the disabled-activity map; one queue for both means a change is
 * applied in click order and reads the stored value only when its turn comes,
 * so neither can overwrite the other with a value it read too early.
 *
 * A queued task must not enqueue and await another task: it would wait on
 * itself.
 */
export class SettingsWriteQueue {
  static #tail = Promise.resolve();

  /** Runs `task` after every task queued before it, whether those failed or not. */
  static enqueue(task) {
    const next = SettingsWriteQueue.#tail.catch(() => {}).then(task);
    SettingsWriteQueue.#tail = next;
    return next;
  }
}
