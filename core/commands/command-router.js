const { createManagedCommandRules } = require('./managed-command-rules');
const { createCommandContext } = require('../contracts/command-context');
const { createCommandResult } = require('../contracts/command-result');
const {
  assertPermissionPolicy,
  createAllowAllPermissionPolicy,
} = require('../ports/permission-policy');
const { assertStateRepository } = require('../ports/state-repository');

function requireConditionResult(value) {
  if (!value || typeof value !== 'object' || typeof value.ok !== 'boolean') {
    throw new TypeError('command condition must return an object with ok.');
  }

  return value;
}

function requireActionResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('command action must return an object.');
  }

  if (value.changed === true) {
    if (
      !value.changes ||
      typeof value.changes !== 'object' ||
      Array.isArray(value.changes)
    ) {
      throw new TypeError(
        'a changed command action must return a changes object.'
      );
    }

    if (
      value.guard != null &&
      (typeof value.guard !== 'object' || Array.isArray(value.guard))
    ) {
      throw new TypeError('a command action guard must be an object.');
    }

    if (value.afterSave != null && typeof value.afterSave !== 'function') {
      throw new TypeError('a command action afterSave must be a function.');
    }
  }

  return value;
}

function createCommandRouter({
  registry,
  stateRepository,
  permissionPolicy,
  commandRules = createManagedCommandRules(),
} = {}) {
  if (!registry || typeof registry.find !== 'function') {
    throw new TypeError('A valid command registry is required.');
  }

  const repository = assertStateRepository(stateRepository);
  const activePermissionPolicy = assertPermissionPolicy(
    permissionPolicy || createAllowAllPermissionPolicy()
  );

  return Object.freeze({
    async run(inputContext) {
      const context = createCommandContext(inputContext);
      const definition = registry.find(context.command);

      if (!definition) {
        return Object.freeze({
          handled: false,
          command: context.command,
          result: null,
        });
      }

      const rule = commandRules(context, definition);
      if (rule.enabled === false) {
        return Object.freeze({
          handled: true,
          command: definition.name,
          result: createCommandResult({
            messages: [
              { text: 'Lệnh này đang tạm dừng. / This command is paused.' },
            ],
          }),
        });
      }
      const intrinsicPermission = await definition.resolvePermission(context);
      // Managed rules can tighten access, never weaken a command's own rule.
      const requiredPermission =
        intrinsicPermission === 'admin' || rule.permission === 'admin'
          ? 'admin'
          : intrinsicPermission;
      const hasPermission = await activePermissionPolicy.isAllowed(
        context,
        requiredPermission
      );
      let isAdmin = hasPermission && requiredPermission === 'admin';

      if (hasPermission && definition.needsAdminFlag === true && !isAdmin) {
        isAdmin = await activePermissionPolicy.isAllowed(context, 'admin');
      }

      const authorization = Object.freeze({ isAdmin, requiredPermission });

      if (!hasPermission) {
        const outcome = {
          ok: false,
          changed: false,
          phase: 'permission',
          code: 'PERMISSION_DENIED',
          requiredPermission,
        };
        const result = createCommandResult(
          await definition.reply(outcome, context, {}, authorization)
        );

        return Object.freeze({
          handled: true,
          command: definition.name,
          result,
        });
      }

      let state = {};
      let loadedState = {};

      try {
        const stateKeys = await definition.resolveStateKeys(context);
        state = stateKeys.length > 0 ? await repository.load(stateKeys) : {};
        loadedState = stateKeys.length > 0 ? structuredClone(state) : {};
      } catch (error) {
        const outcome = {
          ok: false,
          changed: false,
          phase: 'state',
          code: 'STATE_LOAD_FAILED',
          error,
        };
        const result = createCommandResult(
          await definition.reply(outcome, context, state, authorization)
        );

        return Object.freeze({
          handled: true,
          command: definition.name,
          result,
        });
      }

      const condition = requireConditionResult(
        await definition.condition(context, state, authorization)
      );
      let outcome;

      if (!condition.ok) {
        outcome = {
          ...condition,
          ok: false,
          changed: false,
          phase: 'condition',
        };
      } else {
        const { afterSave, ...action } = requireActionResult(
          await definition.action(context, state, condition, authorization)
        );
        let followUp = {};

        if (action.changed === true) {
          const explicitGuard = action.guard;
          let saveOptions = explicitGuard;

          if (!explicitGuard?.expectedActiveVoteId) {
            const expectedState = {};
            for (const key of Object.keys(action.changes)) {
              if (Object.hasOwn(loadedState, key)) {
                expectedState[key] = loadedState[key];
              }
            }

            if (Object.keys(expectedState).length > 0) {
              saveOptions = {
                ...(explicitGuard || {}),
                expectedState: {
                  ...expectedState,
                  ...(explicitGuard?.expectedState || {}),
                },
              };
            }
          }

          try {
            await repository.save(action.changes, saveOptions);
          } catch (error) {
            const isConflict = error?.code === 'STATE_CONFLICT';
            const result = createCommandResult(
              await definition.reply(
                {
                  ...action,
                  ok: false,
                  changed: false,
                  phase: 'state',
                  code:
                    isConflict && explicitGuard?.expectedActiveVoteId != null
                      ? 'STATE_CONFLICT'
                      : 'STATE_SAVE_FAILED',
                  ...(isConflict ? { conflict: true } : {}),
                  condition,
                  error,
                },
                context,
                state,
                authorization
              )
            );

            return Object.freeze({
              handled: true,
              command: definition.name,
              result,
            });
          }

          // External effects that must not happen when the save is rejected.
          followUp = (await afterSave?.()) || {};
        }

        outcome = {
          ok: action.ok !== false,
          ...action,
          ...followUp,
          changed: action.changed === true,
          phase: 'action',
          condition,
        };
      }

      const result = createCommandResult(
        await definition.reply(outcome, context, state, authorization)
      );

      return Object.freeze({
        handled: true,
        command: definition.name,
        result,
      });
    },
  });
}

module.exports = {
  createCommandRouter,
};
