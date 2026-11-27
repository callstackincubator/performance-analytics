import type { Post } from './types';

export const API_BASE = 'https://jsonplaceholder.typicode.com';

export async function fetchPosts(): Promise<Post[]> {
  const response = await fetch(`${API_BASE}/posts`);
  return response.json();
}
