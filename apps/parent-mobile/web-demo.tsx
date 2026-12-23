import React from 'react';
import { useFonts, Nunito_400Regular, Nunito_600SemiBold, Nunito_700Bold, Nunito_800ExtraBold, Nunito_900Black } from '@expo-google-fonts/nunito';
import appConfig from './app.json';
import { ParentApp } from './src/ParentApp';
import { createSampleApi } from './src/sample/sample-api';
import { FontsReadyProvider } from './src/ui/text';

/**
 * Web build for the myhonos.com live demo only: the real family app on the made-up sample family.
 * No HON API, no session, no push, no voice service: the only api is the in-memory sample, so nothing is saved or sent.
 */
const signedOut = { token: async () => null, save: async () => { throw new Error('The demo never signs in.'); }, clear: async () => {}, subscribe: () => () => {} };
let n = 0;
const newKey = () => `5a3f0e21-0000-4000-9000-${String(++n).padStart(12, '0')}`;

export default function WebDemo() {
  const [fontsLoaded, fontError] = useFonts({ Nunito_400Regular, Nunito_600SemiBold, Nunito_700Bold, Nunito_800ExtraBold, Nunito_900Black });
  if (!fontsLoaded && !fontError) return null;
  return (
    <FontsReadyProvider value={fontsLoaded}>
      <ParentApp api={createSampleApi()} session={signedOut} version={appConfig.expo.version} sampleApi={() => createSampleApi()} startInSample newKey={newKey} />
    </FontsReadyProvider>
  );
}
