/**
 * Pool error listener of an operator command. It keeps an otherwise unhandled pool or client error from ending the process
 * with the raw error and stack. A failed query still rejects, and the command handles that.
 */
export const reportedByQuery = (): void => {};
