import { useQuery } from '@tanstack/react-query';

import { narralumeApi } from './api';

/** 画幅、成片规格、响度这些可选项，都从主控的配置来。 */
export const usePlatformOptions = () => useQuery({ queryKey: ['platform-options'], queryFn: narralumeApi.platformOptions, staleTime: Infinity });
