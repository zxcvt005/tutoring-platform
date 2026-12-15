"use client";

import { use } from "react";

import { ActiveCallPageBridge } from "@/components/video-calls/active-call-context";

export default function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <ActiveCallPageBridge callId={id} kind="teacher" />;
}
