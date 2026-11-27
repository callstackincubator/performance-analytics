export type Post = {
  id: number;
  userId: number;
  title: string;
  body: string;
};

export type Album = {
  id: number;
  userId: number;
  title: string;
};

export type Comment = {
  id: number;
  postId: number;
  name: string;
  email: string;
  body: string;
};
