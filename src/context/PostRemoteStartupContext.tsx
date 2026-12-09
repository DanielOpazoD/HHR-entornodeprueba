import React, { createContext, useContext } from 'react';

/**
 * Signals that the opening census day has been confirmed by remote sync (or
 * settled offline / local-only / timed out), so non-critical background reads
 * (avatar refresh, Rayen sync card, clinical document presence badges) can run
 * without competing with the first census snapshot.
 *
 * Defaults to `true` so isolated component and hook tests run without wrapper boilerplate.
 */
const PostRemoteStartupContext = createContext<boolean>(true);

export const PostRemoteStartupProvider: React.FC<{
  ready: boolean;
  children: React.ReactNode;
}> = ({ ready, children }) => (
  <PostRemoteStartupContext.Provider value={ready}>{children}</PostRemoteStartupContext.Provider>
);

export const usePostRemoteStartupReady = (): boolean => useContext(PostRemoteStartupContext);
