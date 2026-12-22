import Image from "next/image";

/** The two example check-in photos, in the FAQ and on the Adjust slip. */
export default function CheckinPhotos({ sizes, className }: { sizes: string; className: string }) {
  return (
    <>
      <Image src="/about/checkin-back.jpg" alt="Example check-in photo, back pose" width={900} height={1200} sizes={sizes} className={className} />
      <Image src="/about/checkin-side.jpg" alt="Example check-in photo, side pose" width={900} height={1200} sizes={sizes} className={className} />
    </>
  );
}
