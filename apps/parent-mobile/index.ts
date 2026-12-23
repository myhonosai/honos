import { registerRootComponent } from 'expo';
import { Platform } from 'react-native';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App).
// The web build is only the myhonos.com live demo (sample family, nothing saved); phones get the real app.
registerRootComponent(Platform.OS === 'web' ? require('./web-demo').default : require('./App').default);
