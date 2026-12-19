/**
 * usePatientSearchQuery
 *
 * Handles the debounced search query against the census application layer.
 * Single responsibility: input → debounce → search → results.
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { searchMasterPatients } from '@/features/census/use-cases/searchMasterPatients';
import type { MasterPatient } from '@/types/domain/patientMaster';

const DEBOUNCE_MS = 300;

export function usePatientSearchQuery() {
  const [query, setQueryRaw] = useState('');
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<MasterPatient[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const searchIdRef = useRef(0);

  const setQuery = useCallback((q: string) => {
    setQueryRaw(q);
    setSearchError(null);
    setSelectedIndex(0);

    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    // Every change of the query retires the search already on its way, also a change that starts none.
    const currentId = ++searchIdRef.current;

    const trimmed = q.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setHasSearched(false);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);

    debounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      try {
        const outcome = await searchMasterPatients(trimmed, undefined, controller.signal);
        if (currentId !== searchIdRef.current || controller.signal.aborted) return;
        if (outcome.status === 'success') {
          setResults(outcome.data);
          return;
        }

        setSearchError(outcome.userSafeMessage || 'No se pudo consultar el índice de pacientes.');
      } catch {
        if (currentId === searchIdRef.current && !controller.signal.aborted) {
          setSearchError('No se pudo consultar el índice de pacientes.');
        }
      } finally {
        if (currentId === searchIdRef.current) {
          setIsSearching(false);
          setHasSearched(true);
        }
      }
    }, DEBOUNCE_MS);
  }, []);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      searchIdRef.current++;
    },
    []
  );

  return {
    query,
    setQuery,
    results,
    isSearching,
    hasSearched,
    searchError,
    retrySearch: () => setQuery(query),
    selectedIndex,
    setSelectedIndex,
  };
}
