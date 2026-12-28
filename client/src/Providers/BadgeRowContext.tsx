import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import { useSetRecoilState } from 'recoil';
import {
  chatToolDefaults,
  Tools,
  Constants,
  LocalStorageKeys,
  AgentCapabilities,
} from 'librechat-data-provider';
import type { TAgentsEndpoint } from 'librechat-data-provider';
import {
  useMCPServerManager,
  useSearchApiKeyForm,
  useGetAgentsConfig,
  useToolToggle,
} from '~/hooks';
import { storedToolSelections } from '~/utils/endpoints';
import { useGetStartupConfig } from '~/data-provider';
import { ephemeralAgentByConvoId } from '~/store';

interface BadgeRowContextType {
  conversationId?: string | null;
  storageContextKey?: string;
  agentsConfig?: TAgentsEndpoint | null;
  skills: ReturnType<typeof useToolToggle>;
  memory: ReturnType<typeof useToolToggle>;
  webSearch: ReturnType<typeof useToolToggle>;
  artifacts: ReturnType<typeof useToolToggle>;
  fileSearch: ReturnType<typeof useToolToggle>;
  codeInterpreter: ReturnType<typeof useToolToggle>;
  searchApiKeyForm: ReturnType<typeof useSearchApiKeyForm>;
  mcpServerManager: ReturnType<typeof useMCPServerManager>;
}

const BadgeRowContext = createContext<BadgeRowContextType | undefined>(undefined);

export function useBadgeRowContext() {
  return useContext(BadgeRowContext);
}

interface BadgeRowProviderProps {
  children: React.ReactNode;
  isSubmitting?: boolean;
  conversationId?: string | null;
  endpoint?: string | null;
  specName?: string | null;
  observeToolAuthorization?: boolean;
}

export default function BadgeRowProvider({
  children,
  isSubmitting,
  conversationId,
  endpoint,
  specName: selectedSpec,
  observeToolAuthorization = false,
}: BadgeRowProviderProps) {
  const lastContextKeyRef = useRef<string>('');

  const { agentsConfig } = useGetAgentsConfig();
  const { data: startupConfig } = useGetStartupConfig();
  const key = conversationId ?? Constants.NEW_CONVO;
  const defaults = endpoint
    ? chatToolDefaults(startupConfig?.modelSpecs, selectedSpec, endpoint)
    : undefined;
  const specName = defaults ? undefined : selectedSpec;
  const hasModelSpecs = (startupConfig?.modelSpecs?.list?.length ?? 0) > 0;

  // Model-only shortcuts and discovered models share tool choices.
  const storageContextKey =
    !specName && hasModelSpecs ? String(Constants.spec_defaults_key) : undefined;

  /**
   * Compute the storage suffix for reading localStorage defaults:
   * - New conversations read from environment key (spec or non-spec defaults)
   * - Existing conversations read from conversation key (per-conversation state)
   */
  const isNewConvo = key === Constants.NEW_CONVO;
  const storageSuffix = isNewConvo && storageContextKey ? storageContextKey : key;

  const setEphemeralAgent = useSetRecoilState(ephemeralAgentByConvoId(key));

  /** Initialize ephemeralAgent from localStorage on mount and when conversation/spec changes.
   *  Skipped when a spec is active — applyModelSpecEphemeralAgent handles both new conversations
   *  (pure spec values) and existing conversations (spec values + localStorage overrides). */
  useEffect(() => {
    if (isSubmitting) {
      return;
    }
    if (specName) {
      // Spec active: applyModelSpecEphemeralAgent handles all state (spec base + localStorage
      // overrides for existing conversations). Reset init flag so switching back to non-spec
      // triggers a fresh re-init.
      lastContextKeyRef.current = '';
      return;
    }
    const contextKey = defaults ? 'chat:' + storageSuffix : storageSuffix;
    if (lastContextKeyRef.current !== contextKey) {
      lastContextKeyRef.current = contextKey;

      const initialValues = { ...defaults, ...storedToolSelections(storageSuffix) };
      setEphemeralAgent((prev) => {
        const missing = Object.entries(initialValues).filter(
          ([name]) => prev?.[name] === undefined,
        );
        return missing.length ? { ...prev, ...Object.fromEntries(missing) } : prev;
      });
    }
  }, [storageSuffix, specName, defaults, isSubmitting, setEphemeralAgent]);

  /** CodeInterpreter hook — sandbox auth is handled server-side by the
   *  agents library, so the toggle no longer has an auth dialog gate. */
  const codeInterpreter = useToolToggle({
    conversationId,
    storageContextKey,
    toolKey: Tools.execute_code,
    localStorageKey: LocalStorageKeys.LAST_CODE_TOGGLE_,
    isAuthenticated: true,
  });

  /** WebSearch hooks */
  const searchApiKeyForm = useSearchApiKeyForm({});
  const { setIsDialogOpen: setWebSearchDialogOpen } = searchApiKeyForm;

  const webSearch = useToolToggle({
    conversationId,
    storageContextKey,
    toolKey: Tools.web_search,
    localStorageKey: LocalStorageKeys.LAST_WEB_SEARCH_TOGGLE_,
    setIsDialogOpen: setWebSearchDialogOpen,
    authConfig: {
      toolId: Tools.web_search,
      queryOptions: { retry: 1 },
    },
  });

  /** FileSearch hook */
  const fileSearch = useToolToggle({
    conversationId,
    storageContextKey,
    toolKey: Tools.file_search,
    localStorageKey: LocalStorageKeys.LAST_FILE_SEARCH_TOGGLE_,
    isAuthenticated: true,
  });

  /** Artifacts hook - using a custom key since it's not a Tool but a capability */
  const artifacts = useToolToggle({
    conversationId,
    storageContextKey,
    toolKey: AgentCapabilities.artifacts,
    localStorageKey: LocalStorageKeys.LAST_ARTIFACTS_TOGGLE_,
    isAuthenticated: true,
  });

  /** Skills hook - using a custom key since it's not a Tool but a capability */
  const skills = useToolToggle({
    conversationId,
    storageContextKey,
    toolKey: AgentCapabilities.skills,
    localStorageKey: LocalStorageKeys.LAST_SKILLS_TOGGLE_,
    isAuthenticated: true,
  });

  /** Memory hook - per-conversation toggle for the inline memory tools */
  const memory = useToolToggle({
    conversationId,
    storageContextKey,
    toolKey: Tools.memory,
    localStorageKey: LocalStorageKeys.LAST_MEMORY_TOGGLE_,
    isAuthenticated: true,
  });

  const mcpServerManager = useMCPServerManager({
    conversationId,
    storageContextKey,
    specName,
    ownsChatSelection: true,
    observeToolAuthorization,
  });

  /* Memoized because this is an inline child of `ChatForm`, which re-renders on
     every keystroke: a fresh value here invalidated every consumer's memo, and
     the palette rebuilt its whole tool, skill and server catalog per character
     typed. */
  const value = useMemo<BadgeRowContextType>(
    () => ({
      skills,
      memory,
      webSearch,
      artifacts,
      fileSearch,
      agentsConfig,
      conversationId,
      storageContextKey,
      codeInterpreter,
      searchApiKeyForm,
      mcpServerManager,
    }),
    [
      skills,
      memory,
      webSearch,
      artifacts,
      fileSearch,
      agentsConfig,
      conversationId,
      storageContextKey,
      codeInterpreter,
      searchApiKeyForm,
      mcpServerManager,
    ],
  );

  return <BadgeRowContext.Provider value={value}>{children}</BadgeRowContext.Provider>;
}
