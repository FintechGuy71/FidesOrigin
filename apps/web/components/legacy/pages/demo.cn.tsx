/* Hand-written: interactive demo page (cn). */
import DemoExperience from "@/components/legacy/DemoExperience";
import { getDictionary } from "@/i18n/dictionaries";

export default function ContentDemoCN() {
  return <DemoExperience lang="cn" dict={getDictionary("cn").demo} />;
}
