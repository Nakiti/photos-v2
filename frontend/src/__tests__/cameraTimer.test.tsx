import React from 'react';
import { Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const mockTakePhoto = jest.fn(async () => ({ path: '/tmp/p.jpg' }));
jest.mock('react-native-vision-camera', () => {
  const { forwardRef, useImperativeHandle } = require('react');
  const Camera = forwardRef((_props: object, ref: any) => {
    useImperativeHandle(ref, () => ({ takePhoto: mockTakePhoto }));
    return null;
  });
  Camera.getCameraPermissionStatus = async () => 'granted';
  return { Camera, useCameraDevice: () => ({ id: 'back' }) };
});
jest.mock('react-native-gesture-handler', () => {
  const chain: any = new Proxy({}, { get: () => () => chain });
  return { Gesture: { Pinch: () => chain }, GestureDetector: 'GestureDetector', GestureHandlerRootView: 'GestureHandlerRootView' };
});
jest.mock('../features/camera/components/TopCameraBar', () => 'TopCameraBar');
jest.mock('../features/camera/components/BottomCameraBar', () => 'BottomCameraBar');
jest.mock('@react-navigation/native', () => ({ useRoute: () => ({ params: { galleryId: 'g' } }) }));
jest.mock('../hooks/useUploadRateLimit', () => ({ useUploadRateLimit: () => ({ canUpload: true }) }));

import CameraScreen from '../features/camera/CameraScreen';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('shows the self-timer counting down and takes one photo however often the shutter is pressed', async () => {
  jest.useFakeTimers();
  const navigate = jest.fn();
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<CameraScreen navigation={{ navigate }} />); });
  const find = (type: string) => renderer.root.findByType(type as any);
  const shown = () => renderer.root.findAllByType(Text).map(t => t.props.children);
  const pressShutter = () => act(async () => { find('BottomCameraBar').props.onShutterPress(); });
  const second = () => act(async () => { await jest.advanceTimersByTimeAsync(1000); });

  await act(async () => { find('TopCameraBar').props.setSelectedTimer(2); });
  await pressShutter();
  expect(shown()).toEqual([2]);
  await pressShutter();
  await second();
  expect(shown()).toEqual([1]);
  expect(mockTakePhoto).not.toHaveBeenCalled();
  await second();
  expect(shown()).toEqual([]);
  expect(mockTakePhoto).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledWith('Preview', { photoUri: 'file:///tmp/p.jpg', galleryId: 'g' });
  await act(async () => { renderer.unmount(); });
  jest.useRealTimers();
});
