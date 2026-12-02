import type { Album, Comment, Post } from './types';

export const API_BASE = 'https://jsonplaceholder.typicode.com';

export async function fetchPosts(): Promise<Post[]> {
  const response = await fetch(`${API_BASE}/posts`);
  return response.json();
}

export async function fetchAlbums(): Promise<Album[]> {
  const response = await fetch(`${API_BASE}/albums`);
  return response.json();
}

export async function fetchPostComments(postId: number): Promise<Comment[]> {
  const response = await fetch(`${API_BASE}/posts/${postId}/comments`);
  return response.json();
}
