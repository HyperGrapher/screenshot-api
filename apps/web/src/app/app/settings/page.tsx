import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@repo/ui/components/card';
import { getSession } from '@/server/session';
import { ThemeToggle } from './theme-toggle';

export default async function SettingsPage() {
  const session = await getSession();
  return (
    <div className="grid max-w-xl gap-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <Card>
        <CardHeader>
          <CardTitle>Account</CardTitle>
          <CardDescription>Sign-up is disabled; accounts are created by seeding.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          <div>{session?.user.name}</div>
          <div className="text-muted-foreground">{session?.user.email}</div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
        </CardHeader>
        <CardContent>
          <ThemeToggle />
        </CardContent>
      </Card>
    </div>
  );
}
