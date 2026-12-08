import { redirect } from "next/navigation";

/** /youtube → the YouTube dashboard's home page. */
export default function YoutubeHome() {
  redirect("/youtube/overview");
}
