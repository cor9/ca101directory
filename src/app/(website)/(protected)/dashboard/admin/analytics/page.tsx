import { HotLeadsTable } from "@/components/admin/hot-leads-table";
import {
  DistributionBarChart,
  DistributionPieChart,
  GrowthLineChart,
  StatCard,
} from "@/components/analytics/analytics-charts";
import { AdminDashboardLayout } from "@/components/layouts/AdminDashboardLayout";
import { siteConfig } from "@/config/site";
import {
  getAnalyticsSummary,
  getListingsByPlan,
  getListingsByStatus,
  getListingsGrowth,
  getReviewRatingDistribution,
  getReviewsGrowth,
  getTopCategories,
  getUsersByRole,
  getUsersGrowth,
} from "@/data/analytics";
import {
  type TrafficMetrics,
  getOverallTraffic,
  getTopVendorPages,
  getTrafficSources,
  getTrafficTrend,
} from "@/lib/analytics/google-analytics";
import { formatEngagementRate } from "@/lib/analytics/ga-reporting-core";
import { currentUser } from "@/lib/auth";
import { verifyDashboardAccess } from "@/lib/dashboard-safety";
import { constructMetadata } from "@/lib/metadata";
import {
  DollarSign,
  FileText,
  Star,
  Target,
  TrendingUp,
  Users,
} from "lucide-react";
import { redirect } from "next/navigation";

export const metadata = constructMetadata({
  title: "Admin • Analytics",
  description: "Platform analytics and insights",
  canonicalUrl: `${siteConfig.url}/dashboard/admin/analytics`,
  noIndex: true,
});

// Force dynamic rendering to show real-time analytics
export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AdminAnalyticsPage() {
  const user = await currentUser();

  if (!user?.id) {
    redirect("/auth/login?callbackUrl=/dashboard/admin/analytics");
  }

  verifyDashboardAccess(user, "admin", "/dashboard/admin/analytics");

  // Fetch all analytics data in parallel
  const [
    summary,
    listingsGrowth,
    usersGrowth,
    reviewsGrowth,
    listingsByPlan,
    listingsByStatus,
    reviewRatings,
    usersByRole,
    topCategories,
    gaTraffic,
    gaTrend,
    gaTopPages,
    gaSources,
  ] = await Promise.all([
    getAnalyticsSummary(),
    getListingsGrowth(30),
    getUsersGrowth(30),
    getReviewsGrowth(30),
    getListingsByPlan(),
    getListingsByStatus(),
    getReviewRatingDistribution(),
    getUsersByRole(),
    getTopCategories(10),
    getOverallTraffic(30),
    getTrafficTrend(30),
    getTopVendorPages(30, 5),
    getTrafficSources(30, 5),
  ]);

  // GA failures are shown as "Unavailable", never as zero traffic.
  const gaFailureReason =
    [gaTraffic, gaTrend, gaTopPages, gaSources]
      .map((r) => ("reason" in r ? r.reason : null))
      .find(Boolean) ?? null;
  const gaStat = (fn: (d: TrafficMetrics) => string) =>
    gaTraffic.ok ? fn(gaTraffic.data) : "Unavailable";
  const trendData = gaTrend.ok ? gaTrend.data : [];
  const sourceData = gaSources.ok ? gaSources.data : [];
  const topPageData = gaTopPages.ok ? gaTopPages.data : [];

  return (
    <AdminDashboardLayout>
      <div className="space-y-8">
        {/* Page Header */}
        <div>
          <h1 className="text-3xl font-bold text-foreground">
            Platform Analytics
          </h1>
          <p className="text-muted-foreground mt-2">
            Comprehensive insights into platform growth, engagement, and
            performance
          </p>
        </div>

        {/* Google Analytics Overview */}
        <div>
          <h2 className="text-2xl font-semibold text-foreground mb-4">
            Directory Traffic (Last 30 Days)
          </h2>
          {gaFailureReason && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-foreground"
            >
              <strong>Google Analytics data is unavailable.</strong>{" "}
              {gaFailureReason} Figures below marked Unavailable are not
              zero traffic; they could not be retrieved.
            </div>
          )}
          <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-4 mb-6">
            <StatCard
              title="Total Users"
              value={gaStat((d) => d.totalUsers.toLocaleString())}
              subtitle="Unique visitors"
              icon={<Users className="h-4 w-4" />}
            />
            <StatCard
              title="Sessions"
              value={gaStat((d) => d.sessions.toLocaleString())}
              subtitle="Total visits"
              icon={<TrendingUp className="h-4 w-4" />}
            />
            <StatCard
              title="Page Views"
              value={gaStat((d) => d.views.toLocaleString())}
              subtitle="Screens viewed"
              icon={<FileText className="h-4 w-4" />}
            />
            <StatCard
              title="Engagement Rate"
              value={gaStat((d) => formatEngagementRate(d.engagementRate))}
              subtitle="Engaged sessions ÷ sessions"
              icon={<Target className="h-4 w-4" />}
            />
          </div>
          <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
            <GrowthLineChart
              data={trendData as any}
              title="Views Trend"
              dataKey="views"
              color="#06FFA5"
            />
            <GrowthLineChart
              data={trendData as any}
              title="Users Trend"
              dataKey="users"
              color="#A8DADC"
            />
          </div>
        </div>

        {/* Traffic Sources & Top Pages */}
        <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
          <div>
            <h2 className="text-2xl font-semibold text-foreground mb-4">
              Top Traffic Sources
            </h2>
            <DistributionBarChart
              data={sourceData.map((s) => ({
                name: s.sourceMedium,
                value: s.sessions,
              }))}
              title="Sessions by Source / Medium"
              color="#E63946"
            />
          </div>
          <div>
            <h2 className="text-2xl font-semibold text-foreground mb-4">
              Top Viewed Vendor Pages
            </h2>
            <DistributionBarChart
              data={topPageData.map((p) => ({
                name: p.title.replace(" - Child Actor 101 Directory", ""),
                value: p.views,
              }))}
              title="Page Views (Last 30 Days)"
              color="#F7C548"
            />
          </div>
        </div>

        {/* Summary Stats Grid */}
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
          <StatCard
            title="Total Listings"
            value={summary.totalListings.toLocaleString()}
            subtitle="Active and pending listings"
            icon={<FileText className="h-4 w-4" />}
          />
          <StatCard
            title="Total Users"
            value={summary.totalUsers.toLocaleString()}
            subtitle="Parents, vendors, and admins"
            icon={<Users className="h-4 w-4" />}
          />
          <StatCard
            title="Total Reviews"
            value={summary.totalReviews.toLocaleString()}
            subtitle={`Average ${summary.avgRating} stars`}
            icon={<Star className="h-4 w-4" />}
          />
          <StatCard
            title="Claim Rate"
            value={`${summary.claimRate}%`}
            subtitle="Listings claimed by vendors"
            icon={<Target className="h-4 w-4" />}
          />
          <StatCard
            title="Paid Conversion"
            value={`${summary.paidListingsRate}%`}
            subtitle="Free → paid upgrade rate"
            trend="up"
            icon={<DollarSign className="h-4 w-4" />}
          />
          <StatCard
            title="Total Favorites"
            value={summary.totalFavorites.toLocaleString()}
            subtitle="User engagement metric"
            icon={<TrendingUp className="h-4 w-4" />}
          />
        </div>

        {/* Growth Trends */}
        <div>
          <h2 className="text-2xl font-semibold text-foreground mb-4">
            Growth Trends (Last 30 Days)
          </h2>
          <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
            <GrowthLineChart
              data={listingsGrowth}
              title="Listings Created"
              color="#FF6B35"
            />
            <GrowthLineChart
              data={usersGrowth}
              title="New Users Registered"
              color="#004E89"
            />
            <GrowthLineChart
              data={reviewsGrowth}
              title="Reviews Submitted"
              color="#F7C548"
            />
            <div className="flex items-center justify-center bg-card border border-border rounded-lg p-8">
              <div className="text-center">
                <TrendingUp className="h-12 w-12 text-primary-orange mx-auto mb-4" />
                <h3 className="text-lg font-semibold text-foreground mb-2">
                  Platform Growth
                </h3>
                <p className="text-muted-foreground max-w-sm">
                  Track daily growth across listings, users, and reviews to
                  monitor platform health and engagement.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Distribution Charts */}
        <div>
          <h2 className="text-2xl font-semibold text-foreground mb-4">
            Distribution Analysis
          </h2>
          <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
            <DistributionPieChart
              data={listingsByPlan}
              title="Listings by Plan"
            />
            <DistributionPieChart
              data={listingsByStatus}
              title="Listings by Status"
            />
            <DistributionPieChart data={usersByRole} title="Users by Role" />
            <DistributionBarChart
              data={reviewRatings}
              title="Review Ratings Distribution"
              color="#F7C548"
            />
          </div>
        </div>

        {/* Top Categories */}
        <div>
          <h2 className="text-2xl font-semibold text-foreground mb-4">
            Popular Categories
          </h2>
          <DistributionBarChart
            data={topCategories}
            title="Top 10 Categories by Listing Count"
            color="#FF6B35"
          />
        </div>

        {/* Hot Leads - Revenue Opportunities */}
        <div>
          <h2 className="text-2xl font-semibold text-foreground mb-4">
            🎯 Revenue Opportunities
          </h2>
          <HotLeadsTable />
        </div>

        {/* Footer Note */}
        <div className="bg-card border border-border rounded-lg p-6">
          <h3 className="text-sm font-semibold text-foreground mb-2">
            📊 About These Analytics
          </h3>
          <p className="text-xs text-muted-foreground">
            All metrics are calculated in real-time from your production
            database. Growth trends show the last 30 days of activity.
            Distribution charts reflect current platform status. Data is
            refreshed on each page load.
          </p>
        </div>
      </div>
    </AdminDashboardLayout>
  );
}
